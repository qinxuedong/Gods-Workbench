# QIN-773 R2 复审真机与窄测验收证据报告

本报告所有窄测、反证、真实浏览器 E2E、四宽双主题截图与 GitHub CI 均绑定同一精确代码 HEAD：

- **QIN / Issue / PR**：QIN-773 · [Issue #1092](https://github.com/qinxuedong/Gods-Workbench/issues/1092) · [PR #1094](https://github.com/qinxuedong/Gods-Workbench/pull/1094)
- **分支与精确代码 HEAD**：`qin-773` @ `58a3b5fd5565d0f83172fe2443b6a331d3c2156c`
- **基线 `origin/master` 与 merge-base**：`2ff18e46cb6e190f1e788513fa9a8328175099bd`（merge-base 等于验证时的 `origin/master` tip，无未合入基线漂移；PR `mergeStateStatus="CLEAN"`、`mergeable="MERGEABLE"`）
- **原生 `Blocked by`**：`[]`（REST `dependencies/blocked_by` 实测）
- **验收日期**：2026-12-23 · **DoD**：GW-DoD-v1（含非首轮 §4.6 返工回复）
- **真机采集工具**：ego-browser 驱动真实 Chromium；页面 `window.fetch` 为原生函数（`fetchIsNative=true`、`pageFetchIntercepted=false`、`networkMode="native-window-fetch-real-loopback-sse-upstream-zero-fetch-stub"`），**零页面 fetch 拦截桩、零业务代码篡改**；后端为隔离启动的真实 FastAPI/uvicorn 服务（运行精确 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c`，`--test` 隔离数据目录）；模型上游为真实回环 HTTP SSE 服务（支持首包后静默 `silent`、正常返回 JSON `normal`、首包后补发迟到字节 `late` 三种真实 socket 行为）。
- **公开脱敏说明**：本目录内所有文本/JSON/脚本描述均已脱敏，不含本机盘符、绝对路径、用户目录或凭据；浏览器免登使用本机受信票据一次性兑换会话 Cookie，不在任何产物中记录票据明文。

## 0. 上轮裁定与本轮闭环索引

| 来源 | 原文链接 | 上轮结论 | 本轮闭环位置 |
|---|---|---|---|
| 独立审核 R1（裁定 CHANGES_REQUESTED） | [#issuecomment-7996512993](https://github.com/qinxuedong/Gods-Workbench/pull/1094#issuecomment-7996512993) | 阻断 1（真实断连/取消后后端槽位不立即释放，4 次取消占满 4 槽致第 5 次 503）、阻断 2（`generateAssets` 将 `run.stopRequested` 并入 `completeStage` 与 `stopStage` 的 `/cancel` 并发双写触发 409 红错）；S1/S2/S3 与范围外词表建议；「写后刷新」浏览器正常出稿链路标注未验 | 阻断 1 见第 1 节；阻断 2 见第 2 节；S1–S3 与写后刷新见第 7、8 节 |
| QA 首轮独立验收（FAIL） | [#issuecomment-7997930390](https://github.com/qinxuedong/Gods-Workbench/pull/1094#issuecomment-7997930390)（同步 [#issuecomment-7997941946](https://github.com/qinxuedong/Gods-Workbench/issues/1092#issuecomment-7997941946)） | B1 客户端取消/断连后后端不主动中断上游读取（4 轮浏览器取消后第 5 次 503；持续吐字 11.74s 不关；6s 流等到 EOF 5861ms 才释放；180s 读超时档裸 socket 断开后 35s 仍占满 4 槽） | 阻断 1 修复直接收口 `handle.close()` 与底层 socket `shutdown`，QA 各子项对位回应见 1.6 节 |
| PM 扩权裁决（方案 A） | [#issuecomment-7997969762](https://github.com/qinxuedong/Gods-Workbench/issues/1092#issuecomment-7997969762) | 批准扩权 `gw/api/routes_ai.py`，**仅限 `_stream_chat` 断连收口最小改动**；Issue「可改文件」与卫生分片同步，不改基础账本 | 范围与合规核对见第 1.7、4 节 |

## 1. 阻断 1 闭环：真实客户端断连/取消后后端立即释放槽位并关闭上游连接

### 1.1 根因回顾与三层收口机制

R1 根因（本轮完全认同并复现确认）：
1. `_stream_chat` 原先把同步生成器 `event_stream()` 交给原生 `StreamingResponse`。Starlette `iterate_in_threadpool` 是普通 async 生成器，不在取消/断连时 close 底层同步生成器；uvicorn 对 FIN 断连的 `send()` 在 `self.disconnected=True` 后静默 `return` 不抛 `OSError`，上游静默时流任务永远收不到写错误。
2. `anyio.to_thread.run_sync` 默认 `abandon_on_cancel=False`：工作线程仍阻塞在 httpx `response.iter_lines()` 底层 `_sock.recv()` 时，任务组取消必须等工作线程函数返回；叠加循环引用，`finally: handle.close()` 依赖上游 EOF、180s 读超时或循环 GC 才执行。
3. 补充跨平台内核差异（本轮在 Linux CI 实测暴露并闭环）：即使主动调用 `handle.close()`，在 **Linux** 内核下线程 A 阻塞 `recv()` 时线程 B 仅对同一 fd 调 `close()` **不会唤醒阻塞的 `recv()` 也不立即发 FIN**（内核在 `recv` 返回前保留 socket 引用）；Windows `closesocket` 会立即打断 `recv`，因此早期代码本机 8/8 通过却在 GitHub Linux CI 失败。

针对以上三点，最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 落地三层配合的最小收口：

#### （1）路由 ASGI 边界主动监听与收口 —— `gw/api/routes_ai.py`（仅限 `_stream_chat`，PM 方案 A 授权内）

- 位置：`_stream_chat`（`gw/api/routes_ai.py:1078`）函数体内 `class _DisconnectStreamingResponse(StreamingResponse)`（`:1095–1134`）与返回替换（`:1136`）；函数体外仅新增 `import asyncio`（`:24`）与 `import anyio`（`:31`）两个标准库/既有依赖导入。
- `__call__` **不调 `super().__call__`**：避免 Starlette 在 `spec_version < 2.4` 分支自行创建任务组跑 `listen_for_disconnect`，与本类监听并发对同一 `receive` 通道产生「双 `receive()` 抢包」。
- 自管单个 `anyio.create_task_group()`：
  - `stream_and_close` 执行 `await self.stream_response(send)`；`except asyncio.CancelledError: raise` 保证取消语义不吞；`except OSError` 视为断连关闭信号；`except Exception` 在未断连时照常 `raise`（不吞真实服务端异常）；`finally` 调 `handle.close()` 并 `task_group.cancel_scope.cancel()`。
  - `watch_disconnect` 循环 `message = await receive()`，收到 `message.get("type") == "http.disconnect"` 退出循环；其 `finally` 块严格执行**不可颠倒的顺序**：
    1. 先 `disconnected = True`；
    2. **先同步 `handle.close()`**（在事件循环线程同步直调安全：`ChatStreamHandle.close()` 内部 `_close_lock` + `_closed` 幂等，先关底层 socket 再 `_slots.release()`，不打到新工作线程，也不调用异步 `receive`）；
    3. **再 `task_group.cancel_scope.cancel()`**。
  - 外层 `finally` 再次幂等 `handle.close()` 兜底。

> **为什么必须先 `handle.close()` 再 `cancel_scope.cancel()`**：若先取消任务组，anyio 任务组会等待 `stream_response` 中 `to_thread.run_sync(_next, ...)` 的工作线程退出（默认 `abandon_on_cancel=False`），而工作线程阻塞在 `recv()`；只有先 `handle.close()` 关闭并 shutdown 上游 socket 让 `recv()` 立即返回 EOF/异常，工作线程才会立即退出，任务组才能无死锁收敛。

#### （2）关闭流资源前 `socket.shutdown(SHUT_RDWR)` —— `gw/settings/chat.py`

- 新增 `_shutdown_stream_sockets(*resources)`（`gw/settings/chat.py:929–960`），并在 `_close_stream_resources`（`:963–971`）第一行（`response.close()`/`client.close()` 之前）调用。
- 实现采用**有界广度优先遍历**定位真实 `socket.socket` 实例：`queue` + 游标 `index`，最多访问 `256` 个节点、深度 `<10`、`seen` 按 `id(obj)` 去重，跳过原始值类型与 `callable`，只沿实例 `__dict__` 属性向下遍历（实测 httpx 0.28.1 同步流链路为 `resp.stream._stream._httpcore_stream._stream._connection._network_stream._sock`，在当前深度与节点预算内稳定命中）。
- 对命中的 `socket.socket` 执行 `obj.shutdown(socket.SHUT_RDWR)`（捕获 `OSError: pass`，已关闭或伪上游对象自动跳过/静默忽略）；随后照常执行原 `for resource in (response, client): resource.close()`（异常 `pass`）与 `self._slots.release()`。
- 结果：`shutdown(SHUT_RDWR)` 立即向对端发送 FIN 并唤醒本机阻塞在 `recv()` 的工作线程返回 EOF，`close()` 与 `_slots.release()` 随后完成，保证 **Windows 与 Linux 行为一致**。

#### （3）同步与非流式路径保持 R1 已验逻辑不变

- 同步 `complete` / `complete_messages` 保持 `finally: slots.release()`；建连失败/非 200 路径保持先 `_close_stream_resources` 再 `slots.release()`；`ChatStreamHandle.close()` 保持 `_close_lock` + `_closed` 单次幂等释放。

### 1.2 阻断 1 新增真实链路契约测试（不依赖手动 `g.close()`）

文件：`tests/contracts/settings/test_qin_773_chat_concurrency_pools.py`（原有 16 项全部保留未删未改语义，净增 8 项共 **24 项**）。

测试基础设施（`:520` 起 `_SilentAfterFirstChunkUpstream` 与 `real_disconnect_servers`）：
- 上游真实 `ThreadingTCPServer` 绑定 `127.0.0.1:0`：对 `stream: true` 请求返回真实 `HTTP/1.1 200` + `Transfer-Encoding: chunked` 首帧 `first-chunk`，随后**进入永久静默循环**（绝不主动 EOF、绝不补发数据），仅用带超时的 `recv` 观测后端是否主动关闭上游 TCP 连接并记录 `peer_closed_times`；非流式请求返回固定 JSON `reply="fifth-ok"`。
- 后端启动**真实 uvicorn Server** 绑定 `127.0.0.1:0` 临时回环端口（真实 HTTP 协议栈，非 TestClient 内存传输），加载真实产品 FastAPI 路由；前端客户端使用**原始 `socket.create_connection`** 手写 HTTP/1.1 SSE 请求。

| 测试函数（行号） | 参数/用例数 | 真实输入动作 | 核心断言（从不手动调用 `g.close()`） |
|---|---|---|---|
| `test_real_uvicorn_tcp_disconnect_fin_rst_release_slot_and_upstream`（`:813`） | `endpoint ∈ {/api/chat/agent, /api/chat}` × `close_mode ∈ {fin, rst}` 共 4 例 | 真实 TCP 收到首帧后 `fin`（正常 close）或 `rst`（`SO_LINGER(1,0)`）断开客户端 socket | `active_count` 在 **<2.0s** 内归 0（`_wait_active_zero(2.0)`）；上游 `peer_closed_times` 非空且首次上游感知对端关闭时间距断连 **<2.0s**（`:832–833`） |
| `test_real_uvicorn_four_disconnects_then_fifth_foreground_not_503`（`:837`） | `/api/chat/agent`、`/api/chat` 共 2 例 | `fin → rst → fin → rst` 连续 4 次真实断连，随后发第 5 个非流式 `POST /api/chat` | 4 次断连每次释放耗时均 `<2000ms`；第 5 次请求返回 **HTTP 200** 且 `body["reply"] == "fifth-ok"`（绝不撞 503）；结束时 `_fg_active() == 0` |
| `test_asgi_http_disconnect_releases_slot_without_manual_generator_close`（`:898`） | 1 例 | 向真实 FastAPI `app(scope, receive, send)` 的 `receive` 投递 `{"type": "http.disconnect"}`（上游未 EOF） | `active_count` <2.0s 归 0；路由任务在 `asyncio.wait_for(task, timeout=3.0)` 内正常返回退出（不死锁）；2s 内上游 `peer_closed_times` 非空 |
| `test_stream_task_cancellation_releases_slot_without_manual_generator_close`（`:948`） | 1 例 | 对外层请求 `task.cancel()`（模拟 BaseHTTPMiddleware 任务取消），`receive` 阻塞在未收到新消息 | 2.0s 内任务退出并释放 `active_count` 归 0；2.0s 内 `upstream.peer_closed_times` 非空（本轮补强的上游关闭断言） |

上述 8 个真实断连用例连同 16 个原有池/上限/503/手动 close 用例在 `test_qin_773_chat_concurrency_pools.py` 中共 **24 passed**（本机单文件 24 项实测 `24 passed in 45.62s`）。

### 1.3 真实浏览器 E2E（最终 HEAD，原生 fetch，直接推翻 QA 4.1 复现）

绑定 HEAD：`58a3b5fd5565d0f83172fe2443b6a331d3c2156c`（隔离后端进程启动时精确 checkout 此提交，数据目录完全隔离）。对应 JSON：[`e2e-r2-results.json`](e2e-r2-results.json)（`passed=true`、`pageFetchIntercepted=false`、`fetchIsNative=true`）。

步骤：通过真实 `PUT /api/providers`（HTTP 200）把可控上游配置为模型源，在真实页面 `/static/embeds/episode-pipeline.html` 选中真实流水线 `ep-0001`。上游设为 `silent`（首包后持续静默，模拟慢思考模型 180s 内不出字也不断流），对 `button[data-script-review]`（「送审 (SUBMIT AUDIT)」）连续 4 轮真实鼠标点击并在流在途时用真实鼠标点击 `[data-chat-cancel]`（「取消本次请求」），第 5 轮切上游为 `normal` 后第 5 次真实 UI 点击「送审」：

| 轮次 | 取消前上游打开流数 | 取消后上游打开流数 | 上游主动关闭 TCP 时延（距点击开始） | UI 解锁时延（距点击完成） | 观测到 `canceling` 态 | 页面 toast | 第 5 次结果 |
|---|---:|---:|---:|---:|---|---|---|
| 1 | 1 | 0 | **114 ms** | 3 ms | 是 | 「已取消本次请求」（非 error 类） | — |
| 2 | 1 | 0 | **103 ms** | 1 ms | 是 | 「已取消本次请求」（非 error 类） | — |
| 3 | 1 | 0 | **78 ms** | 1 ms | 是 | 「已取消本次请求」（非 error 类） | — |
| 4 | 1 | 0 | **80 ms** | 2 ms | 是 | 「已取消本次请求」（非 error 类） | — |

- 汇总（JSON `disconnectSummary`）：`count=4`、`maxUpstreamCloseMs=114`、`maxUiUnlockMs=3`、`allClosedWithin2s=true`、`allOpenStreamsZero=true`、`allSawCancelingState=true`、`allShowNonErrorCancelToast=true`。注意 `upstreamClosedLatencyFromClickDoneMs` 出现 `-3 ~ -6 ms` 负值的原因：上游 socket 关闭回调与浏览器端轮询 `clickDone` 时间戳跨进程时钟/事件循环先后差约数毫秒，上游 TCP 关闭与点击动作几乎同刻（百毫秒内）完成。
- **第 5 次真实点击「送审」（对照 R1/QA 100% 撞 503 的场景）**：HTTP 成功返回（`httpStatusImplicit200=true`）、`durationMs=845`、**`errorToasts=[]`**（零红色错误 toast）、按钮完成解锁（`trace` 中 `running` → `dataChatState=null`、`disabled=false`），审阅历史新增 1 条且 `foundScore86=true`、`score86Verdict` 以「审核通过」开头、`score86DimensionsCount=7`、`has86InPageText=true`，成功 toast「审核管 agent 已返回评分与意见」。两张截图见第 8 节。
- **显式非流式探针**：第 5 次完成后另发显式 `POST /api/chat`（`stream:false`）返回 **HTTP 200**（`explicitHttpProbeAfter5.status=200`）；全部结束时上游 `openStreams=0`（`upstreamOpenStreamsAfterProbe=0`），上游累计收到的流请求原始计数为 `upstreamStreamRequestsTotal=10`（含页面内部各次流调用；每次取消后上游打开流数均立即归零）。

### 1.4 Linux CI 暴露的跨平台 socket 问题与闭环时间线（如实记录）

1. 中间 HEAD `fc7e8c2b`（合入 `origin/master` 后、尚未加 socket `shutdown`）推送触发 CI Run [`51369155938`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51369155938)：9 个 job `success`，唯独 `Python contracts shard c-agent-settings-godcanvas-auth`（job `158709212438`）失败，汇总 **`1389 passed, 5 failed`**：4 个真实 uvicorn 断连用例报 `AssertionError: 断连后后端未主动关闭上游 TCP 连接`（`peer_closed_times == []`，但此前的 `active_count` 2s 内归零检查已通过），外加 ASGI 断连用例 `asyncio.wait_for(task, timeout=3.0)` 超时。
2. 根因定位：Linux 内核线程 A 阻塞 `recv()` 时线程 B 只 `close(fd)` 不唤醒 `recv`、不发 FIN；`_stream_chat` 在 `handle.close()` 后等 `to_thread.run_sync` worker 退出，Linux 下 worker 仍在 `recv` 阻塞直到 httpx 超时。
3. 在原 Cut 白名单文件 `gw/settings/chat.py`（属于本票 Cut 原有可改文件，无需再次扩权）内新增 `_shutdown_stream_sockets`（`:929`），关闭前执行 `shutdown(SHUT_RDWR)`；并在任务取消测试中补充 `upstream.peer_closed_times` 断言。
4. 为缩短远端反馈周期，先在本机 **WSL 真实 Linux 内核**用 `/tmp` 独立 venv 预验（Python 3.12.3、starlette 0.50.0、httpx 0.28.1、uvicorn 0.33.0；`PYTHONDONTWRITEBYTECODE=1`、`-p no:cacheprovider`、不往仓库目录传 `--basetemp`、不污染 WSL 全局包）：
   - 运行：`python -m pytest tests/contracts/settings/test_qin_773_chat_concurrency_pools.py -k "real_uvicorn or asgi_http_disconnect_releases or stream_task_cancellation_releases" -q -p no:cacheprovider`
   - 原生结果：**`8 passed, 16 deselected in 13.37s`，`WSL_LINUX_PYTEST_EXIT=0`**。
   - 被测工作区文件与随后提交的 `58a3b5fd` 字节完全一致（提交后 `git status --short` 为空）。
5. 非 force 提交 `58a3b5fd`（`fix(QIN-773): 关闭流式资源前执行 socket shutdown 确保 Linux 立即打断上游读取`）推送后，最终 CI Run [`51372985360`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360) 首次运行即 **10/10 job 全部 `success`**（shard c 与此前偶发的 `b-assets-browser-2` 均一次通过）。`fc7e8c2b` 的失败属于本票新增测试在 Linux 平台暴露的自身缺陷迭代修复，非票面外失败（详见第 10 节「范围外失败与中间提交失败说明」）。

### 1.5 为什么 `_stream_chat` 的反证不会被 `chat.py` 的 `shutdown` 掩盖

`_shutdown_stream_sockets` 位于 `_close_stream_resources` 内部，只在 `handle.close()` 或建连异常清理被调用时才执行。当把路由返回类型退回原生 `StreamingResponse`（反证 R2-1）时，没有任何组件在客户端断连/流任务取消时主动调用 `handle.close()`：上游又保持永久静默绝不发 EOF，因此 worker 的 `recv` 不会收到对端关闭、槽位与上游 socket 均不释放。最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 实测该反证 **8/8 全部变红**（见第 5.1 节），证明断连立即释放依赖路由层 `_DisconnectStreamingResponse` 接线而非偶然因素。

### 1.6 对 QA R1 报告（#issuecomment-7997930390）各阻断子项的对位回应

| QA R1 子项 | QA 在 `a38fb5a` 实测现象 | 最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 机制与验证回应 |
|---|---|---|
| 4.1 浏览器连续 4 次取消后第 5 次点「生成」撞 503 | 前端 25–30ms 解锁并提示已取消，但上游残留连接 `[1,2,3,4]`，第 5 次 HTTP 503 | 同一「真实隔离 uvicorn + 真实页面原生 fetch + 首包后静默上游 + 连续 4 次取消 + 第 5 次送审」场景实测：每轮取消后上游打开流立即为 0（主动关闭 TCP 时延 114/103/78/80ms），第 5 次 UI 送审成功返回 200 并落 86 分审阅结果，`errorToasts=[]`；另跑后端真实 uvicorn 4 次 FIN/RST 断连后第 5 次非流式 `/api/chat` 200 |
| 4.2.1 上游持续吐字但浏览器 TCP 全断，上游 11.74s 不关 | uvicorn `send()` 对 FIN 静默 return 不抛错，导致循环继续拉上游字节 | 新收口不再依赖 `send` 抛错：由 `watch_disconnect` 直接读取 ASGI `http.disconnect` 主动调用 `handle.close()` + socket `shutdown(SHUT_RDWR)` 打断上游连接。测试特意选用更严苛的**上游发首包后永久静默（上游不再发任何数据让 send 触发写错误）**条件，FIN 与 RST 均在 2s 内上游观测到 TCP 关闭（实测亚秒级） |
| 4.2.2 6s 匀速流等到上游 EOF（5861ms）才释放 | 释放由上游 EOF 驱动 | 断连释放由客户端断连事件本身驱动：上游绝不 EOF 的测试断言 `<2.0s` 释放槽位且 `<2.0s` 关闭上游 socket；浏览器 E2E 取消后上游关闭 TCP 实测 78–114ms |
| 4.2.3 裸 socket `shutdown(SHUT_RDWR)`+`close()` 35s（180s 读超时档）与 28.8s（30s 档）占满 4 槽 | 后端一直等 httpx 读超时 | 测试不设置上游短超时，上游首包后无限期静默（覆盖远超 30s/180s 的超时窗口内必须释放），原始 TCP `SO_LINGER(1,0)` RST 与 FIN 断连均在 2s 内释放槽位并关闭上游 socket；第 5 次请求立即 200 |
| 4.5 / 五、建议替换仅靠手动 `.close()` 的伪断连与补「上游持续流」两类覆盖 | 原测试只手动 `g.close()` | 新增 8 个用例全部走真实 uvicorn TCP FIN/RST、真实 ASGI `receive` 投递 `http.disconnect` 或外层 `task.cancel()`，**从不手动调用同步生成器 `.close()`**；原手动 close 测试作为幂等单测保留。对「上游持续吐字」场景：因 `_stream_chat` 断连收口与上游是否继续吐字完全解耦（先 `handle.close()` 关 socket 再 cancel 任务组），上游持续写只会更快在 `recv`/`send` 收到连接重置而退出，不会再残留；同时真实 ASGI `http.disconnect` 与任务取消两条纯事件路径亦已独立验证 |

### 1.7 PM 方案 A 授权边界与可改文件核对

- PM 扩权原文与授权评论：项目 owner / PM 在会话中明确回复「方案 A」，批准扩权 `gw/api/routes_ai.py` **仅限 `_stream_chat` 断连收口最小改动**；已记录于 Issue 正文「可改文件」新增第 6 项（注明仅限 `_stream_chat`、2026-12-23 PM 方案 A 扩权）与授权评论 [#issuecomment-7997969762](https://github.com/qinxuedong/Gods-Workbench/issues/1092#issuecomment-7997969762)。**先落盘 Issue 授权记录与分片，后修改 `routes_ai.py`**。
- `gw/api/routes_ai.py` 相对 `origin/master` 的完整改动经 `git diff origin/master...HEAD -- gw/api/routes_ai.py` 核验**只有两处**：
  1. 文件顶部导入区新增 `import asyncio` 与 `import anyio`（模块级、不位于任何函数体内）；
  2. `_stream_chat` 函数体内新增局部 `class _DisconnectStreamingResponse(StreamingResponse)` 与 `return StreamingResponse(` → `return _DisconnectStreamingResponse(`。
  文件内其余所有路由、函数、鉴权、请求/响应契约（如 `ChatRequest`、`_chat`、`/api/chat`、`/api/chat/agent` 路由装饰器与签名）**零改动**。
- `git diff origin/master...HEAD --name-only` 精确 **8 个文件**，8/8 全部命中 Issue 当前「可改文件」清单：

| # | 文件 | 变更概述 |
|---|---|---|
| 1 | `gw/api/routes_ai.py` | 仅限 `_stream_chat` 断连收口（PM 方案 A 扩权）+ 顶部 2 行 import |
| 2 | `gw/settings/chat.py` | 前后台双池、可配上限与钳制、503 脱敏摘要、句柄幂等释放；`_shutdown_stream_sockets` 跨平台关闭上游 socket |
| 3 | `gw/asset_registry/video_descriptions.py` | 2 处 `complete_messages` 显式传 `pool="background"`（`:306`、`:515`） |
| 4 | `web/js/modules/episode-pipeline.js` | `CHAT_LOCK_GROUPS` 7 组防重入锁、「取消本次请求」按钮与 abort 断流、取消代际守卫、`generateAssets` 四分支收尾（`:2479`） |
| 5 | `tests/contracts/settings/test_qin_773_chat_concurrency_pools.py` | 新增后端测试文件，24 项（原 16 + 新增真实断连 8） |
| 6 | `tests/frontend/qin-773-episode-action-reentry-abort.test.mjs` | 新增前端测试文件，19 pass（真实 `import()` 产品 `.mjs` 字节副本 + Mini DOM + SSE 桩 + 严格 CAS 顺序桩） |
| 7 | `tests/frontend/node-files.txt` | 仅新增 1 行本票测试文件路径（合并 `origin/master` 时由并集驱动双侧保留） |
| 8 | `tests/hygiene/fixtures/admissions/issue-1092.json` | 仅本票分片：`files` 为上述 8 文件（含获批扩权 `routes_ai.py`），`admitted_files=[]`、`accepted_test_files=[]`；SHA-256 `2668b0d91826a4397868880181fdb0773d77d2ed277740cf53bd6b64ed3f5d02` |

- **禁改红线全部零触碰**：`.github/workflows/ci.yml`、所有 lock 文件、`LICENSE`、`NOTICE`、`CLA.md`、`THIRD_PARTY_NOTICES.md`、`web/vendor/**`、基础卫生账本 `tests/hygiene/fixtures/cleanroom_admission_metadata.json` 均未改动；PR 分支内无二进制、无图片/字体/音视频、无 `.bat`。截图证据单独放 `qin-773-evidence` 证据分支，绝不混入 PR 分支。

## 2. 阻断 2 闭环：`generateAssets` 拆分 `stopRequested` 与 `externalSignal`，保证 `/cancel` 单一写入

### 2.1 修复位置与四分支语义

位置：`web/js/modules/episode-pipeline.js:2479`（`generateAssets` 的 `catch (error)` 内，单行函数内精确替换片段，**修复前后文件总行数均不变**：修复前后均为 3338 行，相对 `origin/master` 3183 行为 `+155` 行；10 个 `<select>` 行列位置保持 `126, 385, 418, 965, 1094, 1764, 1834, 2711, 2712, 3043` 与总数 10 零漂移，`hygiene-lines` 门禁与 CI 前端门禁通过）。

四支 `catch` 分支（按判定顺序）：

| 分支 | 判定条件 | 收尾行为 | 写入方与 CAS 语义 |
|---|---|---|---|
| 1 | `run?.stopRequested`（120s `autoStopTimer`、轮询 120s 超时检查、`stopStage` 共同设置） | `await loadPipelines().catch(() => {}); return;`（恢复 `origin/master` 基线语义） | **绝不调用 `completeStage`、不发 `/complete`**；阶段终态与提示完全由 `stopStage` 的 `POST .../stages/assets/cancel` 单一写入（版本 +1 一次） |
| 2 | `externalSignal?.aborted && !run?.stopRequested`（仅本票新增「取消本次请求」按钮来源） | `try { await completeStage('assets', pipeline.pipeline_id, {status: 'failed', message: '已取消本次资产提取'}); } catch (_) { await loadPipelines().catch(() => {}); } return;` | 唯一写方，只发 1 次 `/complete`，落 `status='failed'`（非 `cancelled` 不可重启终态，保证资产阶段之后可重新生成） |
| 3 | `error?.name === 'AbortError'`（来源不明的 AbortError） | `await loadPipelines().catch(() => {}); return;` | 按基线保守刷新返回，不补写 `/complete`，避免非单一写方冲突 |
| 4 | 其他真实异常（非取消失败） | `if (run?.controller) run.controller.abort(); try { await completeStage(..., {status: 'failed', message: error?.message || '资产提取失败'}); } catch (_) {} throw error;` | 失败路径保留原 `completeStage(failed)` 并继续向调用方抛出由上层统一展示 |

代码单行注释已写明分支 2 选择 `failed` 而非 `/cancel` 的意图（对应审核建议 S1，见第 7.2 节）。

### 2.2 行为级回归测试（严格 CAS 顺序与并发时序）

前端测试 `tests/frontend/qin-773-episode-action-reentry-abort.test.mjs` 将产品 `web/js/modules/episode-pipeline.js` 字节级复制到独立临时 `.mjs` 并核验 SHA-256 后真实 `import()`（**不用 `vm` 执行片段、不做正则匹配冒充行为**），内置 Mini DOM 宿主与 SSE 流桩。API 桩严格按后端 `gw/episode_pipeline/repository.py` 的顺序模拟 **`_require_stage_version`（先查版本，不一致立即返回 409 `VERSION_CONFLICT`）→ 状态/词表检查 → 版本 +1**，写请求与 GET 带 `8ms` 真实 `setTimeout` 网络延迟；遇 409 走产品真实 `recoverStageVersionConflict` 逻辑（若触发必弹红错 toast「内容已变化，请刷新」，会被测试捕获导致失败）。

覆盖场景与断言（原 12 项保留，新增 7 个嵌套计数通过项共 **19 pass**）：
1. **120s 自动停止**（直接调用产品 `ensureAssetRun` 注册的 `autoStopTimer` 真实回调，内部走 `stopStage(pipeline, 'assets', true)`）：覆盖 `/cancel` 先到、「若误发 `/complete` 先到」两种到达顺序。断言：全程只发起且只落库 **1 次 `/cancel`**、**0 次 `/complete`**、`expected_version` 恒为停止前版本 V、版本仅 +1、终态 `cancelled`、**0 个带 `error` class 的 toast**、无「内容已变化，请刷新」、最终停留非报错文案「资产生成已自动停止，可重新执行」、组内按钮恢复可点。
2. **手动 `stopStage`**（触发产品 `[data-stage-stop]` 事件委托入口，调用 `stopStage(..., automatic=false)`）：同样两种到达顺序，断言 1 次 `/cancel`、0 次 `/complete`、0 红错 toast、终态 `cancelled`、非报错文案「资产生成已停止，可重新执行」。
3. **资产「取消本次请求」按钮专项**：`externalSignal` abort（`run.stopRequested=false`），断言 3 个并行子请求 signal 全 abort、不发 `/cancel`、**恰好 1 次 `/complete`**（`status='failed'`、`message='已取消本次资产提取'`、`expected_version=V`）、阶段落 `failed` 且版本 +1、非报错「已取消本次请求」提示、按钮解锁（与 QA §五对「3 子请求全 abort、无红错」的实测一致）。

## 3. GW-DoD §4.2 真实产品入口行为验证汇总

本票真实产品入口行为证据（全部绑定 `58a3b5fd5565d0f83172fe2443b6a331d3c2156c`）不依赖静态源码正则，均运行真实产品代码与真实链路：

1. **真实产品入口一：真实 Chromium 页面 `/static/embeds/episode-pipeline.html` + ego-browser（零 fetch 桩）**
   - 真实免登会话（受信票据换 Cookie）、真实 `PUT /api/providers` 配置上游、真实流水线 `ep-0001`；
   - 连续 4 次真实鼠标点击「送审」并在途点击真实渲染出的「取消本次请求」→ 真实 TCP 断连打到隔离真实 uvicorn → 后端主动关闭上游 TCP 并释放槽位 → 第 5 次真实 UI「送审」200 成功且审阅结果区真实渲染 86 分仪表与 7 个维度分数；
   - 真实点击 16 格（4 宽 × 2 主题）连点 3 次与取消验证、`running/canceling/after` 三态 DOM/计算样式/几何回读与真实 CDP 断点下拍摄的 `canceling` 画面；
   - 慢窗口 300ms/2000ms 真实挂起 SSE 连点拦截、上游忽略/迟到字节（1.6s 后补发迟到文本）后持久化 `localStorage` `scriptOutput` 冷读回读 SHA 不变。
2. **真实产品入口二：真实 uvicorn HTTP 服务 + 原始 TCP 客户端 FIN/RST + 真实 FastAPI ASGI 路由**
   - `test_real_uvicorn_*` 启动真实 uvicorn 监听本地回环临时端口，客户端以原始 TCP socket 手写 HTTP 请求并在收到真实 SSE 首帧后 FIN/RST 断开，上游为真实回环 TCP 服务；
   - ASGI 断连与外层任务取消测试调用真实 `app(scope, receive, send)`（产品路由、`chat_runtime.open_chat_stream`、httpx 客户端与信号量池全真实，仅模型上游地址指向可控回环 TCP 服务）；
   - 契约测试运行前端模块 `.mjs` 原字节 `import()`（非 `vm` 代码片段）与后端真实 `chat.py` 池逻辑。

## 4. GW-DoD §4.1 当前 HEAD 的命令原生输出与退出码

执行环境：在 `HEAD = 58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 且 `git status --short` 为空的干净 worktree（`<worktree>`）中执行；命令中的 `<外部临时 basetemp>` 指操作系统临时目录下的仓外专用目录（例如系统 `%TEMP%` 下路径，不在源码仓库内，避免触发项目 `PROD_PATH_IN_REPOSITORY` 保护造成环境性误报）。

### 4.1.1 后端本票与受影响域窄测（含票面要求的 `tests/contracts/settings` 与 `tests/hygiene` 全量）

命令：
```bash
py -3.11 -m pytest tests/contracts/settings tests/hygiene tests/contracts/assets/test_qin_657_video_descriptions.py tests/contracts/observability/test_phase12_chat_metrics.py -n 4 --dist loadscope -q --no-header -p no:cacheprovider --basetemp=<外部临时 basetemp>
```
- **退出码：`0`**（`BACKEND_EXIT=0`）
- 原生输出尾部摘录：
```text
    from websockets.server import WebSocketServerProtocol
-- Docs: https://docs.pytest.org/en/stable/how-to/capture-warnings.html
581 passed, 7 skipped, 2 warnings in 101.90s (0:01:41)
```
- 说明：覆盖 `tests/contracts/settings` 全目录（含 `test_qin_773_chat_concurrency_pools.py` 24 项与 QIN-627/638 迁移契约）、`tests/hygiene` 全目录（含本票分片 `issue-1092.json` 校验、行数/`hygiene-lines` 与禁改文件门禁）以及直接受影响的 `test_qin_657_video_descriptions.py`（`video_descriptions` 视频描述）与 `test_phase12_chat_metrics.py`（对话指标）。2 条 warning 均为依赖库 `websockets.legacy` 弃用提示，与产品代码无关。完整日志与绑定同一 HEAD 的 CI 全量日志见 [CI Run 51372985360](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360)。

### 4.1.2 前端引用 `episode-pipeline` 的全部 18 个测试文件（含本票新增测试）

命令（文件清单见下方折叠块）：
```text
node --test --test-reporter=tap tests/frontend/c12-t4-timeline-sync.test.mjs tests/frontend/c13-t2-player.test.mjs tests/frontend/c14-t3-multi-take.test.mjs tests/frontend/c8-t3-production-review-context.test.mjs tests/frontend/c8-t4-storyboard-version-review.test.mjs tests/frontend/c9-t2-production-real-actions.test.mjs tests/frontend/c9-t3-storyboard-real-actions.test.mjs tests/frontend/qin-493-navigation-project-context.test.mjs tests/frontend/qin-555-production-timeline-lut.test.mjs tests/frontend/qin-613-theme-preference-fix.test.mjs tests/frontend/qin-631-native-select-pilot.test.mjs tests/frontend/qin-645-signal-flow-retired.test.mjs tests/frontend/qin-746-episode-create-formdata.test.mjs tests/frontend/qin-749-episode-script-reply.test.mjs tests/frontend/qin-751-script-review-json.test.mjs tests/frontend/qin-758-script-output-budget-streaming.test.mjs tests/frontend/qin-773-episode-action-reentry-abort.test.mjs tests/frontend/typography-governance.test.mjs
```
- **退出码：`0`**（`FRONTEND_EXIT=0`）
- 原生输出尾部：
```text
1..119
# tests 139
# suites 1
# pass 139
# fail 0
# cancelled 0
# skipped 0
# todo 0
# duration_ms 3003.7043
```
- 其中本票新增专项 `tests/frontend/qin-773-episode-action-reentry-abort.test.mjs` 单独运行亦为 `# tests 19` / `# pass 19` / `# fail 0`（退出码 0）。
- 补充运行 `tests/frontend/ui-governance.test.mjs`（不直接含字符串 `episode-pipeline` 但覆盖页面 UI 规范）：
  - 命令：`node --test --test-reporter=tap tests/frontend/ui-governance.test.mjs` → **退出码 `0`**，原生计数 `# tests 17` / `# pass 17` / `# fail 0`。
  - 口径对齐：QA 上轮统计的「引用 `episode-pipeline` 的 18 个 `.test.mjs`」在本 HEAD 即 **139 pass**；加上 `ui-governance.test.mjs` 的 17 项后合计 **19 个测试目标共 156 pass / 0 fail**，与上轮部分返工阶段报告的 156 项口径完全一致。

<details>
<summary>18 个引用 episode-pipeline 的前端测试文件精确清单</summary>

- `tests/frontend/c12-t4-timeline-sync.test.mjs`
- `tests/frontend/c13-t2-player.test.mjs`
- `tests/frontend/c14-t3-multi-take.test.mjs`
- `tests/frontend/c8-t3-production-review-context.test.mjs`
- `tests/frontend/c8-t4-storyboard-version-review.test.mjs`
- `tests/frontend/c9-t2-production-real-actions.test.mjs`
- `tests/frontend/c9-t3-storyboard-real-actions.test.mjs`
- `tests/frontend/qin-493-navigation-project-context.test.mjs`
- `tests/frontend/qin-555-production-timeline-lut.test.mjs`
- `tests/frontend/qin-613-theme-preference-fix.test.mjs`
- `tests/frontend/qin-631-native-select-pilot.test.mjs`
- `tests/frontend/qin-645-signal-flow-retired.test.mjs`
- `tests/frontend/qin-746-episode-create-formdata.test.mjs`
- `tests/frontend/qin-749-episode-script-reply.test.mjs`
- `tests/frontend/qin-751-script-review-json.test.mjs`
- `tests/frontend/qin-758-script-output-budget-streaming.test.mjs`
- `tests/frontend/qin-773-episode-action-reentry-abort.test.mjs`
- `tests/frontend/typography-governance.test.mjs`
</details>

### 4.1.3 `ruff`（改动行零新增诊断）

命令：
```bash
py -3.11 -m ruff check gw/api/routes_ai.py gw/asset_registry/video_descriptions.py gw/settings/chat.py tests/contracts/settings/test_qin_773_chat_concurrency_pools.py
```
- **退出码：`0`**；原生输出：
```text
All checks passed!
```
- 本次改动的 4 个 Python 文件 `ruff check` 全文件 `All checks passed!`（零诊断）；既有 ruff 基线未做范围外清理，与 `origin/master` 相比**零新增诊断**。CI 中的 `Ruff lint and dependency lock guard` job 亦 `success`。

### 4.1.4 卫生、洁净室准入、diff 与 `<select>` 完整性门禁

1. 洁净室准入检查：
   - 命令：`py -3.11 tests/hygiene/cleanroom_admission.py .` → **退出码 `0`**，原生输出：
   ```text
   EXIT_CODE=0
authorized_issue_file_sets: 248
admission_shards: 234
admitted_files: 119
union_digest: 608d6198eecd47c3aaa5d10d866e0ebac064906426eca6c0c3db75632aa9539f
   ```
   - **关于 `union_digest` 与 R1 不同的说明**：R1 时 QA 记录 `admission_shards: 232`（或后续基线 233）与 `union_digest: 834658a3…`，本轮 `admission_shards: 234`、`admitted_files: 119` 与 R1 基线中的 `admitted_files: 119` **完全一致未变**；`union_digest` 变化的原因是①合并最新 `origin/master` 带入了主干新增/更新的其他票分片，②本票分片 `issue-1092.json` 按 PM 方案 A 扩权把获批文件 `gw/api/routes_ai.py` 加入了本票 `files`（`admitted_files` 依然为 `[]`，未触碰基础账本 `cleanroom_admission_metadata.json`）。`tests/hygiene` 全量包含在上方 581 passed 内全过。
   - 本票分片 `tests/hygiene/fixtures/admissions/issue-1092.json` 当前 SHA-256：`2668b0d91826a4397868880181fdb0773d77d2ed277740cf53bd6b64ed3f5d02`（与最终 HEAD 提交内 blob 一致）。
2. 差异空白检查：`git diff origin/master...HEAD --check` → **退出码 `0`**，输出为空。
3. `node-files.txt`：仅新增 1 行 `tests/frontend/qin-773-episode-action-reentry-abort.test.mjs`，符合字典序；CI `Frontend contracts and binary guard`（含防漏登记门禁与二进制白名单检查）`success`。
4. `episode-pipeline.js` 与基线结构约束：`<select>` 共 10 个（行号 `126, 385, 418, 965, 1094, 1764, 1834, 2711, 2712, 3043`）与 R1 完全一致，无结构或行号漂移。

### 4.1.5 本票相关但 GitHub CI 不自动执行的项目

- 本机隔离真实后端 + 真实 OpenAI 兼容可控回环 SSE 上游 + ego-browser 真机 E2E、四宽双主题 `canceling` CDP 断点截图、300ms/2000ms 慢窗口与迟到字节持久化冷读验证：CI 无对应浏览器外部可控模型上游编排，已在本地按绑定当前 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 完整实测并落盘于本目录（第 3、6、7、8 节）。
- WSL 真实 Linux 内核断连用例预验（已在第 4.1.1 本机窄测和 Linux CI Run `51372985360` 同环境正式覆盖，WSL 结果作为预验附加佐证记录于第 1.4 节）。

### 4.1.6 绑定当前 HEAD 的 GitHub CI 与门禁状态

- **CI Run [`51372985360`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360)**：`headSha=58a3b5fd5565d0f83172fe2443b6a331d3c2156c`，`status=completed`，`conclusion=success`，**10/10 job 全部 `success`（首次运行即全绿）**：

| Job 名称 | status | conclusion | 链接 |
|---|---|---|---|
| Ruff lint and dependency lock guard | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722477610) |
| Governance performance budget | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478262) |
| Python contracts shard c-agent-settings-godcanvas-auth | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478285) |
| Python contracts shard d-longtail-sweep | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478359) |
| Python contracts shard b-assets-browser-2 | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478386) |
| Frontend contracts and binary guard | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478466) |
| Python contracts shard b-assets-browser-1 | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478480) |
| Python contracts shard b-assets-core | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478546) |
| Python contracts shard b-assets-browser-3-sweep | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478554) |
| Python contracts shard a-projects-media-prompts | completed | success | [job 链接](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360/job/158722478698) |

- **CLA Assistant Run [`51372982351`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372982351)**：`headSha=58a3b5fd5565d0f83172fe2443b6a331d3c2156c`，`status=completed`，`conclusion=success`。
- PR 实时回读 `statusCheckRollup`：**11/11 全部 `SUCCESS`**（含 `CLAAssistant`），`headRefOid="58a3b5fd5565d0f83172fe2443b6a331d3c2156c"`，`mergeStateStatus="CLEAN"`，`mergeable="MERGEABLE"`，`isDraft=false`。

## 5. GW-DoD §4.3 改坏关键接线反证（3 个，全部在最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 当场执行）

执行方式：新建绑定精确提交 `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 的**独立 `--detach` 临时 worktree**（不污染开发 worktree），先从工作区文件读入原始字节并计算 SHA-256，只做工作区精确字符串替换（不 `git add`、不提交），运行票面窄测命令记录改坏退出码与原生输出；随后用**内存原始字节写回**恢复并断言 SHA-256 与改坏前完全一致，重跑同一命令记录恢复退出码。3 项恢复后 `git status --short` 全部为空，临时 worktree 已移除。

### 5.1 反证 R2-1：阻断 1 真实断连主动收口接线（路由层断连监听被旁路）

- **改坏的关键接线**：`gw/api/routes_ai.py:1136` 将 `_stream_chat` 的响应类型由带断连监听的 `_DisconnectStreamingResponse` 退回 R1 的原生 `StreamingResponse`，使客户端 `http.disconnect`、流任务取消与写异常都不再触发 `handle.close()` 与任务组收口。
- **精确可复现改法**（`gw/api/routes_ai.py` 第 1136 行单行替换）：
```diff
--- a/gw/api/routes_ai.py
+++ b/gw/api/routes_ai.py
@@ -1136 +1136 @@
-    return _DisconnectStreamingResponse(
+    return StreamingResponse(
```
- **改坏后运行的命令**：
  `py -3.11 -m pytest tests/contracts/settings/test_qin_773_chat_concurrency_pools.py -k "real_uvicorn or asgi_http_disconnect_releases or stream_task_cancellation_releases" -q --tb=line -p no:cacheprovider`
  - **退出码：`1`**（日志标记 `MUTATION_EXIT=1`、`EXIT_CODE=1`）
  - 原生结果尾部：
  ```text
  8 failed, 16 deselected, 2 warnings in 80.43s (0:01:20)
  ```
  - 8 个失败用例及原生报错摘要（完整提取自本次运行日志）：

  - 机理核对：7 项因前台槽位 `active_count` 在上游未 EOF 时 2.0s 内仍为 1（或 4 次断连后首次循环即卡槽）报 `AssertionError`；ASGI `http.disconnect` 用例则因路由协程挂在工作线程等待上 3s 未返回而报 `TimeoutError`。证明新测试能精准拦住「只有手动 `g.close()` 才释放」的伪断连回归。
- **恢复后运行的命令**：同一 pytest 命令。
  - **退出码：`0`**（`RESTORE_EXIT=0`）；恢复前文件字节 SHA-256 与原始 HEAD 文件完全一致（`restoredSha256Match=true`）
  - 原生结果尾部：
  ```text
  8 passed, 16 deselected, 2 warnings in 14.85s
  ```

### 5.2 反证 R2-2：阻断 2 `generateAssets` 将 `stopRequested` 混入 `completeStage` 双写

- **改坏的关键接线**：`web/js/modules/episode-pipeline.js:2479` `generateAssets` 的 `catch` 首个分支。把「`run.stopRequested` 时只 `loadPipelines` 由 `/cancel` 单写」改回「`run.stopRequested` 时也调用 `completeStage`」，精确重现 R1 `if (run?.stopRequested || ...) { completeStage(...) }` 与 `stopStage` 的 `/cancel` 并发双写。
- **精确可复现改法**（`web/js/modules/episode-pipeline.js` 第 2479 行单行内片段精确替换，唯一匹配）：
```text
- 原文片段：if (run?.stopRequested) { await loadPipelines().catch(() => {}); return; }
+ 改坏片段：if (run?.stopRequested) { try { await completeStage('assets', pipeline.pipeline_id, {status: 'failed', message: '已取消本次资产提取'}); } catch (_) { await loadPipelines().catch(() => {}); } return; }
```
- **改坏后运行的命令**：
  `node --test --test-reporter=tap tests/frontend/qin-773-episode-action-reentry-abort.test.mjs`
  - **退出码：`1`**（`MUTATION_EXIT=1`）
  - 原生 TAP 计数：
  ```text
  # pass 13
  # fail 6
  ```
  - 精确变红项（与测试拓扑一致，TAP fail 计数 = 4 个嵌套失败子用例 + 2 个父 test 汇总失败）：
    - `not ok 9 - QIN-773 R1 阻断2回归：资产 120s 自动停止（autoStopTimer → stopStage）只由 /cancel 单一写入，两种到达顺序均 0 红错`（其下 `cancel 先到 / complete 若误发后到`、`complete 若误发先到 / cancel 后到` 2 个子用例失败 + 父 test 汇总失败）
    - `not ok 10 - QIN-773 R1 阻断2回归：手动 stopStage 与请求 abort 并发时也只发一次 /cancel、0 红错`（其下 2 个到达顺序子用例失败 + 父 test 汇总失败）
    - 原有 12 项与「取消本次请求」外部 signal 落 `failed` 专项 1 项保持通过（13 pass），证明反证只击中 `/cancel` 与 `/complete` 双写边界，未误伤单写方路径。
- **恢复后运行的命令**：同一 node 命令。
  - **退出码：`0`**（`RESTORE_EXIT=0`）；字节备份写回后 SHA-256 与改坏前完全一致
  - 原生 TAP 结果：
  ```text
  # pass 19
  # fail 0
  ```

### 5.3 反证 R2-3：后台池隔离接线破坏（后台打标任务挤占前台池）

- **改坏的关键接线**：`gw/asset_registry/video_descriptions.py:515`（第 2 处打标/标签后台任务调用；`:306` 第 1 处保持不动）把显式 `pool="background"` 改成 `pool="foreground"`。
- **精确可复现补丁**：
```diff
--- a/gw/asset_registry/video_descriptions.py
+++ b/gw/asset_registry/video_descriptions.py
@@ -515 +515 @@
-        pool="background",
+        pool="foreground",
```
- **改坏后运行的命令**：
  `py -3.11 -m pytest tests/contracts/settings/test_qin_773_chat_concurrency_pools.py -k test_video_descriptions_video_and_label_jobs_explicitly_use_background_pool -q --tb=line -p no:cacheprovider`
  - **退出码：`1`**（`MUTATION_EXIT=1`）
  - 原生输出尾部：
  ```text
  原生断言摘要（`--tb=line`）：`AssertionError: assert ['foreground', 'background'] == ['background', 'background']`
  FAILED tests/contracts/settings/test_qin_773_chat_concurrency_pools.py::test_video_descriptions_video_and_label_jobs_explicitly_use_background_pool
  1 failed, 23 deselected in 1.27s
  ```
- **恢复后运行的命令**：同一 pytest 命令。
  - **退出码：`0`**（`RESTORE_EXIT=0`）；SHA-256 恢复一致
  - 原生输出尾部：
  ```text
  1 passed, 23 deselected in 1.13s
  ```

> 附注（首轮原有其余反证的处理）：R1 审查报告中审核官已独立复跑 M1（同上方池隔离反证）、M2（`ChatStreamHandle.events()` 的 `finally: self.close()` 改 `pass` 致 2 项红）、M3（删 `chatActionRuns.set(key, run)` 致前端全红）并裁定作者反证真实有效（PASS）。本轮受 GW-DoD §4.3「1–3 个反证」数量口径约束，主列表只列上述 3 个在最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 当场实跑的反证；M2（`chat.py` `events()` finally 关闭幂等）相关代码在 `58a3b5fd` 保持原样且原有手动 close 测试仍在 24 项窄测内全过。R1 旧 4 处反证原始记录仍可在上一轮提交 `9985a5ef…` 的 `report.md` 与 PR 历史正文中回溯（commit 固定链接不失效）。

## 6. 绑定最终 HEAD 的四宽双主题截图与「取消中」真实态验证（GW-DoD §4.5）

### 6.1 采集方法与真实性保证

- 与 §4.1、§4.2 同一 HEAD：`58a3b5fd5565d0f83172fe2443b6a331d3c2156c`（隔离服务进程版本横幅与进程加载代码精确对应该提交）。
- 8 格 = `theme ∈ {dark, light}` × `width ∈ {724, 900, 1440, 1920}`（视口高度 1050，对应 JSON `viewportWidth`/`viewportHeight`）。
- 主题切换使用**产品官方脚本接口 `window.StudioTheme.apply(theme)`**（写入 `localStorage` 并同步设置 `html`/`body` 的主题属性、`studio-theme-*`/`theme-*` 类与 `color-scheme`），避免只写 `localStorage` 导致 `body` 残留旧 `theme-dark` 类。每格在 `running`、`canceling`、`after` 三个阶段逐一核验：`htmlDataTheme`、`bodyDataTheme`、`colorScheme`（`light`→`light`，`dark`→`dark`）与 `body` 的 `theme-light`/`theme-dark` 类全部一致（`themeAttributesAndColorSchemeVerified=true`）。
- `running` 阶段真实点击「送审」，上游 `silent` 挂起 SSE；`running` 中额外执行 3 次按钮 `click()` 验证锁防重入，`upstreamStreamRequestsDelta=1`（只发出 1 条上游流请求）。
- **如何拍到真实 `canceling` 态（不改 DOM/不改样式/不造假画面）**：真实 fetch abort 下 `canceling` 仅持续约 1–4ms，普通轮询截图根本来不及按快门（R1 能截到是因为当时用了响应 abort 较慢的 fetch 桩流）。本轮用 ego 内置浏览器的原生 **CDP `Debugger` 断点**：
  1. 开启 `Debugger.enable` 与 `Debugger.setBreakpointByUrl`（`urlRegex: "episode-pipeline\\.js"`——**故意不加 `$` 结尾锚点**，因为产品脚本 URL 带 `?v=...` 缓存查询串；0-based 行 `3185`、列 `0`，位于 `cancelChatAction` 执行 `toast('正在取消本次请求…', false)` 后、进入异步 `abort` 收尾前的同步闭合位置；设置断点前已通过 HTTP 拉取服务端实际返回的脚本校验该行内容）；
  2. 触发真实 `[data-chat-cancel]` 点击（不 await 完成）；CDP 断点将页面 JS 暂停在「状态与文案已更新为 `canceling`、微任务尚未继续推进 abort 解锁」的原子边界；
  3. 暂停期间用 `Runtime.evaluate` 回读确认 `data-chat-state === "canceling"` 并测量矩形与计算样式，执行 `Page.captureScreenshot` 写 PNG 后立即再次回读确认仍为 `canceling`（两次回读均 `canceling` 才记 `cancelingPixelsVerified=true`）；
  4. 截图完成后立即 `Debugger.removeBreakpoint` + `Debugger.resume` + `Debugger.disable` 放行页面 JS，让真实取消流自然完成并解锁（8 格 `after` 阶段均回读到自然解锁后状态）。
  - 全程不修改 DOM 节点、不修改 CSS、不调用测试专用函数强设状态，画面就是产品自身渲染出的 `canceling` 真实界面。
- 每张 PNG 均已独立核验 PNG 魔数、IHDR 像素宽度等于对应宽度格值，且文件 SHA-256 与 [`four-width-results.json`](four-width-results.json) 中记录的 `runningSha256`/`cancelingSha256` 完全一致（逐图哈希另汇总于 [`verification-summary.json`](verification-summary.json)）。对应完整机器回读与 SHA 见同目录 `four-width-results.json`（`allPassed=true`）。

### 6.2 8 格计算样式与几何回读摘要

- 8/8 格 `pass=true`；`running` 阶段 `btnDisabled=true`、`data-chat-state="running"`；`canceling` 阶段 `btnText="取消中…"`、`btnDisabled=true`、`dataChatState="canceling"`、`cancelText="取消中…"`、`cancelDisabled=true`、`cancelWhiteSpace="nowrap"`；`after` 阶段 `dataChatState=null`、`btnDisabled=false`、取消按钮移除（`cancelText=null`）。
- 三阶段 `overlapArea` 全部为 `0`；`cancelInViewport=true`；`docHorizOverflow=0`、父容器可换行；每个格上游流增量请求均为 `upstreamStreamRequestsDelta=1`。
- 按钮对比度实测（两主题一致清晰）：忙碌按钮背景 `rgb(33, 29, 21)`、前景文字 `rgb(201, 184, 143)`；取消按钮暖金色文字与深色底对比清晰。

| 主题 | 宽度 | running 回读 | canceling 回读（CDP 暂停态前后一致） | 取消解锁后 after 回读 | 上游流请求增量 |
|---|---:|---|---|---|---:|
| dark | 724 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| dark | 900 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| dark | 1440 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| dark | 1920 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| light | 724 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| light | 900 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| light | 1440 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |
| light | 1920 | running / disabled=true / overlap=0 | canceling / 文案「取消中…」/ cancelDisabled=true / overlap=0 | state=None / disabled=false | 1 |

> **主题底盘基线的如实说明（重要）**：
> 本模块页面底盘颜色被 `web/css/pages/episode-pipeline.css:815` 的 `html body.gw-signal.gw-page--episode-pipeline { --sf-bg: #090a0d !important; background-color: #090a0d !important; }` 硬编码写死（选择器权重 `(0,2,2)` 与浅色变量块相同但声明位置在后）。因此即便官方 `window.StudioTheme.apply('light')` 已把 `html[data-theme]`、`body[data-theme]`、`body.theme-light` 类与 `color-scheme: light` 全部正确切到浅色，**剧集制片面板的底盘像素仍是曜石黑金底色**：
> - `dark` 格实测 `bodyBg=rgb(10, 16, 22)`、`mainPanelBg=rgb(13, 15, 20)`、`sfBgToken=#0a1016`；
> - `light` 格实测 `bodyBg=rgb(9, 10, 13)`、`mainPanelBg=rgb(13, 15, 20)`、`sfBgToken=#090a0d`。
> 这是产品基线既有的固定「黑金硬件设计系统」外观（R1 审核与 QA 截图中浅色格面板底色同样为深色，当时 R1 已按按钮文字/边框对比度清晰判 PASS）。由于 `web/css/**` **不在本票 Cut「可改文件」范围内**，本票严格遵守白名单未越权修改该 CSS，仅在 JSON 中如实记录 `bodyBg`/`mainPanelBg`/`sfBgToken` 与 `themeBaselineChassisNote`，绝不把深色面板冒充浅色面板。两格 `data-theme` 属性、`color-scheme` 与按钮禁用态/取消态均已真实区分。

### 6.3 16 张四宽双主题截图（16/16 绑定 `58a3b5fd5565d0f83172fe2443b6a331d3c2156c`）

| dark | 724 | ![dark 724 running](QIN-773-dark-724-running.png) | ![dark 724 canceling](QIN-773-dark-724-canceling.png) |
| dark | 900 | ![dark 900 running](QIN-773-dark-900-running.png) | ![dark 900 canceling](QIN-773-dark-900-canceling.png) |
| dark | 1440 | ![dark 1440 running](QIN-773-dark-1440-running.png) | ![dark 1440 canceling](QIN-773-dark-1440-canceling.png) |
| dark | 1920 | ![dark 1920 running](QIN-773-dark-1920-running.png) | ![dark 1920 canceling](QIN-773-dark-1920-canceling.png) |
| light | 724 | ![light 724 running](QIN-773-light-724-running.png) | ![light 724 canceling](QIN-773-light-724-canceling.png) |
| light | 900 | ![light 900 running](QIN-773-light-900-running.png) | ![light 900 canceling](QIN-773-light-900-canceling.png) |
| light | 1440 | ![light 1440 running](QIN-773-light-1440-running.png) | ![light 1440 canceling](QIN-773-light-1440-canceling.png) |
| light | 1920 | ![light 1920 running](QIN-773-light-1920-running.png) | ![light 1920 canceling](QIN-773-light-1920-canceling.png) |

## 7. 慢窗口、迟到结果丢弃、写后刷新与 AC × 风险矩阵

### 7.1 慢窗口 `300ms` / `2000ms`（风险表「异步 · 慢」）

真实 SSE 流在指定延迟窗口内挂起不完成，期间对产品按钮连点 3 次后再真实点击取消：

| 延迟档位 `delayMs` | 挂起与连点期间上游流增量 `upstreamStreamsDeltaDuring` | 保持期后仍为 `running` 且按钮 disabled | 取消后解锁 | 判定 `pass` |
|---:|---:|---|---|---|
| 300 ms | 1 | true | true | true |
| 2000 ms | 1 | true | true | true |

（与前端单测 `300ms`/`2000ms` 连点用例双重验证；慢流期间取消按钮文案为「取消本次请求」可见可点。）

### 7.2 迟到结果不污染工作台（风险表「异步 · 取消」「异步 · 乱序」）与取消落 `failed` 意图说明

- 上游 `late` 模式行为：先正常吐出首帧 SSE，随后挂起，计划在 **1.6s 后补发迟到正文**「【迟到结果】这段旧响应正文绝不应写入工作台。」（测试验证全程真实网络与真实产品流读取，非 fetch 桩人为延迟 resolve）。
- 用户在流在途（首包后约 200ms 量级发起取消操作，实测从取消确认到解锁观测 `unlockMsAfterLateCancel=388ms`，含 CDP/轮询观测开销）点击「取消本次请求」：
  - 截图 [`QIN-773-dark-1440-late-discarded-toast.png`](QIN-773-dark-1440-late-discarded-toast.png)（1440×1050，SHA 与 JSON `lateSha256` 一致）拍摄时页面可见 toast 列表 `visibleToastsAtScreenshot` 为 `["已取消本次请求"]`（非 error 类）；
  - 等上游计划补发迟到的 1.6s 时刻早已过去（最终回读时刻距取消后经过 `afterLateObservedMsPastCancel=3388ms`）再冷读 `localStorage` 持久化工作台：`beforeLate` 与 `afterLate` 的 `ws.scriptOutput`（`"# 初始剧本\n\n## 场次 01\n夜，废弃车站。"`）**SHA-256 完全相同**（`6e74d259f6489d33…`，完整哈希见 JSON），`historyLen` 前后均为 `0`，`lateTextInPersisted=false`，`errorToastCount=0`，`btnDisabled=false`，`dataChatState=null`（`lateDiscarded=true`）。
  - 机制解释：真实 `AbortController.abort()` 直接取消浏览器 `fetch` 响应体流读取，同时后端 `_stream_chat` 断连收口主动关闭上游 TCP socket，迟到字节不会继续被读取或送入 `reader.read()`；叠加前端 `signal?.aborted` 取消代际守卫（在流读取后、写 `scriptOutput`/`history` 前拦截），从「网络层断流 + 前端代际守卫」两层保证迟到回包不污染界面与持久化数据。

迟到丢弃截图：

![迟到结果已丢弃非错误 toast](QIN-773-dark-1440-late-discarded-toast.png)

### 7.3 正常出稿写后刷新（补齐 R1 矩阵唯一「未验」浏览器链路项）

R1 矩阵 3.2 中「异步 · 写后刷新」被标为「未验（仅指本轮浏览器正常出稿全链路，非阻断，下轮复审抽查）」。本轮在最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 上已用真实页面完整跑通：
- 第 5 次真实点击「送审」后上游 `normal` 模式返回合法评分 JSON，产品在 `sendReview` 中真实执行 `remember(pipeline, data, 'script-review', review)` 写审阅历史、`setPending(pipeline, pendingKey, '')` 清 pending、`render()` 重绘审阅结果区并 `toast('审核管 agent 已返回评分与意见')`。
- 机器回读（`e2e-r2-results.json` `fifthRequest`）：`durationMs=845`、`foundScore86=true`、`score86Verdict="审核通过：核心冲突明确、夜入车站的悬念递进紧凑，可进入下一步。"`、`score86DimensionsCount=7`、`has86InPageText=true`、`successToast="审核管 agent 已返回评分与意见"`、`errorToasts=[]`、解锁后 `btnDisabled=false`（`trace` 末态 `dataChatState=null, disabled=false`）。
- 截图目视核验（两张均已人工查看）：
  - `QIN-773-r2-e2e-5th-review-card.png`（1514×1097）清晰展示「审核结果机架面板」：综合质量评分 `86 / 100 PTS` 绿色圆环、「审核通过」徽标、7 个固定维度（故事推进、角色与情感、对白质量、节奏控制、追读力、去 AI 味、格式规范）均为 `86` 分卡片，右上角浮出非错误 toast「审核管 agent 已返回评分与意见」，底部「按意见修改」「确认，进入下一步」正常可点，送审按钮已恢复可点空闲态。
  - `QIN-773-r2-e2e-5th-review-score.png`（1514×1097）为同一次结果的另一视口取景。

![第 5 次送审评分 86 落审阅区卡片视图](QIN-773-r2-e2e-5th-review-card.png)

![第 5 次送审评分 86 顶部视图](QIN-773-r2-e2e-5th-review-score.png)

### 7.4 AC × 风险矩阵（最终 HEAD 口径）

| 项 | 风险表要求 / AC | 最终 HEAD 验证结论 | 判定 |
|---|---|---|---|
| AC1 防重入锁与加载态 | 7 组覆盖全部 `/api/chat/agent` 等文本动作按钮，执行中 disabled + 加载态，禁止重复派发 | `CHAT_LOCK_GROUPS`（`:3051`）7 组；`startChatAction` 同 key 返回 `existing.promise` 且 `chatActionRuns.set(key, run)`（`:3157`）；8 格连点 3 次与 300/2000ms 慢窗口上游流增量恒为 1 | PASS |
| AC1 取消断流前端 | 可见「取消本次请求」，点击 `abort()` 立即中止 SSE、恢复可点并给「已取消」非报错提示 | 8 格 `after` 全部解锁、取消按钮移除；4 轮 E2E UI 解锁 1–3ms、非 error toast「已取消本次请求」 | PASS |
| AC1 后端断连立即释放槽位 | 流中断后后端立即释放并发槽位 | `_stream_chat` 局部 `_DisconnectStreamingResponse` 监听 `http.disconnect` / 取消先 `handle.close()` 再 cancel 任务组 + `chat.py` `shutdown(SHUT_RDWR)`；真实 TCP FIN/RST、ASGI disconnect、`task.cancel` 测试 ≤2s 归零且上游 socket 关闭；浏览器 4 轮取消上游流每轮归零、第 5 次 200 | PASS（R1 阻断 1 已闭环） |
| AC2 前后台分池隔离 | 前台默认 4、后台默认 2，`video_descriptions.py` 等后台显式后台池，互不挤占 | `:306`/`:515` 显式 `pool="background"`；正反双向池隔离测试全过；反证 R2-3 改坏后台归属必红、恢复必绿 | PASS |
| AC2 可配上限与安全边界 | `GW_CHAT_MAX_CONCURRENT_FOREGROUND` / `GW_CHAT_MAX_CONCURRENT_BACKGROUND` 上下界钳制 | 默认 4/2，上下界前台 `(1, 32)`、后台 `(1, 16)`，非法值/越界值冷读回落与钳制用例经真实路由通过 | PASS |
| AC2 503 脱敏摘要 | `pool`/`limit`/`active_count`/`oldest_age_seconds` 齐全，不自动重试、不泄路径/凭据 | `chat.py:268` 白名单合并四项字段；真实路由与 R1/QA 实测 503 `detail` 字段与文案正确（R1 已验 PASS，前端 503 展示与解锁测试在最终 HEAD 窄测通过） | PASS |
| AC2 正常/异常/断开 100% 释放 | 同步与 SSE 正常、异常、客户端断开均 100% 释放 | 正常与上游异常 `finally` 释放（R1 已验 PASS，最终 HEAD 窄测全过）；客户端断开释放由本轮真实 TCP/ASGI/浏览器 E2E 实证 | PASS（R1 阻断 1 已闭环） |
| AC3 测试与登记、窄测与 ruff | 两测试文件存在并登记 `node-files.txt`；`tests/contracts/settings`、`tests/hygiene` 全绿；ruff 零新增诊断 | 后端文件 24 pass；前端文件 19 pass 已登记 `node-files.txt`；后端窄测 `581 passed, 7 skipped`（含两目录全量）退出码 0；前端 18 引用文件 139 pass + `ui-governance` 17 pass；ruff `All checks passed!` 退出码 0 | PASS |
| UI 宽度 724/900/1440/1920 | 加载态与取消按钮不溢出、可点击 | 8 格 `overlapArea=0`、`cancelInViewport=true`、无横向溢出 | PASS |
| UI 主题 dark / light | 禁用态与取消按钮对比度清晰 | 官方 `StudioTheme.apply` 切换，三阶段 `htmlDataTheme`/`bodyDataTheme`/`colorScheme`/类名一致；底盘固定曜石黑金为基线既有设计（已如实披露）；按钮字/底对比清晰 | PASS |
| UI 选中态（空闲/进行中禁用/取消中） | 三态清晰可辨 | `running`「剧本生成中…」disabled → `canceling` 双处「取消中…」disabled 真实 CDP 断点截图（非 DOM 篡改）→ 解锁恢复 | PASS |
| 异步 · 失败 | 模拟 503 或 500 展示明确错误并可靠解锁 | 前端测试覆盖 503 `CHAT_CAPACITY_EXCEEDED` 与非 JSON 异常：展示 error toast 并可靠解锁；R1 真实满池 503 浏览器展示与解锁亦 PASS（`streamTextRequest` 直接读 `detail.message` 逻辑未变） | PASS |
| 异步 · 慢 | 300ms / 2000ms 期间多次点击不发第二条 | 真实浏览器两档慢窗口连点 3 次 `upstreamStreamsDeltaDuring=1` | PASS |
| 异步 · 取消 | 中止请求、释放槽位、迟到不污染 | 全部实测达标（第 1、7.2 节），阻断 1、阻断 2 均已闭环 | PASS |
| 异步 · 乱序 | 取消后再发新请求按序号渲染，旧结果丢弃 | 4 轮连续「发起 → 取消 → 再发起」前 4 轮未写入任何审阅内容；`finally` 以请求序号 `id` 匹配才清锁 | PASS |
| 异步 · 写后刷新 | 正常完成后恢复按钮并刷新审阅/改稿区 | 第 5 次真实送审 845ms 完成，审阅历史 +1、`score=86` 与 7 维度写入并在 DOM 渲染，按钮恢复可点 | PASS（补齐 R1 未验项） |
| 进程 · 并发 | 后台满（2/2）时前台仍可并发至 4/4，互不阻塞 | 契约测试 `test_foreground_saturated_background_still_runs_and_summary_fields` 与反向用例全过 | PASS |
| 持久化 · 恢复（票面勾适用） | 断连或异常退出时保证槽位恢复满额，不永久死锁 | 客户端断连后毫秒级释放并恢复满额（第 5 次不再 503）；异常退出亦走 `finally` / `close()` 幂等释放 | PASS |
| 其余 N/A 项（进程冷/热启动、陈旧锁、退出、持久化失败点、冷读、schema） | N/A | 不新增子进程、不落盘锁文件、不改数据库 Schema；env 上限冷读另有测试覆盖 | N/A（合理） |

## 8. GW-DoD §4.4 受影响调用者、状态、副作用全集与删改断言说明；§4.6 返工回复

### 8.1 受影响调用者完整列表（落实建议 S2）

- **前端调用入口**（均经 `episode-pipeline.js` 的 `handleChatActionClick` / `CHAT_LOCK_GROUPS` 分派，或 `streamTextRequest` 发起）：
  - 触发 `/api/chat/agent`（SSE）与 `/api/chat` 的 8 组业务函数（9 个函数入口）：`generateScript`（生成剧本）、`sendReview('script')`（剧本送审）、`reviseScript`（按意见修改剧本）、`sendReview('storyboard')`（分镜送审）、`reviseStoryboard`（分镜审核/按审核意见重拆相关入口）、`generateAssets`（资产设定提取，内部 3 路并发 `callTextAgent` 共享同一外部 signal）、`generateOutline`（分镜大纲生成）、`splitShots`（分镜拆分）、`generateVideoScripts`（视频脚本生成）。
  - 底层请求函数：`callTextAgent`（`/api/chat/agent`）、`callTextModel` / `callText`（`/api/chat`）以及 `streamTextRequest` 的 SSE `reader.read()` 循环（取消守卫行 `:2326`、`:2375` 等）。
  - 资产停止/取消相关调用方：`ensureAssetRun` 的 `autoStopTimer`（`:2065` 定义，120s 阈值 `ASSET_AUTO_STOP_MS`）、`syncAssetPolling` / `pollAssetStage` 120s 检查、`stopStage`（`:2245`）、「取消本次请求」按钮（`[data-chat-cancel]` 委托 `:3278` → `cancelChatAction` `:3179`）。
- **后端对话池调用方完整清单**：
  1. `/api/chat`（同步与 SSE）与 `/api/chat/agent`（SSE）：经 `gw/api/routes_ai.py` `_stream_chat` / 同步分支 → 默认 `foreground` 池（用户交互请求）。
  2. `gw/asset_registry/video_descriptions.py:306`（视频描述）与 `:515`（标签/打标）：显式 `pool="background"` → `background` 池。
  3. `gw/api/agent_integration.py:201`（`asyncio.to_thread(chat_runtime.complete_messages, ...)`，未传 `pool`）：默认落 `foreground` 池。属外部 Agent 集成工具的用户触发文本调用，本票未改其池归属。
  4. `gw/api/routes_settings.py:663`（`/api/providers/{id}/chat` 设置页模型对话测试调 `chat_runtime.complete` 未传 `pool`）：默认 `foreground` 池。用户在设置页手动发起的单次连通性测试，归前台符合交互语义。
  5. `error_response` 序列化 503：不占池槽位，仅合并四项脱敏摘要字段。
- **公开签名兼容性**：`complete_messages`（`chat.py:530`）新增可选参数 `pool: str = FOREGROUND_POOL`（`:539`），既有未传 `pool` 调用方行为不变（前台）；`open_chat_stream` 新增可选 `pool` 默认前台；兼容别名 `_CHAT_SLOTS` 继续指向共享前台池信号量对象；非法池标识在发起请求前拒绝（`test_invalid_pool_identifier_rejected_without_request` 覆盖）。`_stream_chat` 对外请求/响应模型与路由路径未变，仅改变 SSE `Response` 子类的断连生命周期行为。

### 8.2 受影响状态与迁移

- **前端聊天动作组状态机**（key 为 `${pipelineId}:${group.key}`）：
  - `idle`（锁表无记录、按钮启用）→ 点击经 `startChatAction` → `running`（写入 `chatActionRuns`、按钮 `disabled=true`、`aria-busy="true"`、`data-chat-state="running"`、`is-loading chat-action-busy`、渲染「取消本次请求」按钮）；
  - `running` → 点击 `[data-chat-cancel]` 进入 `canceling`（`data-chat-state="canceling"`、动作按钮与取消按钮均 `disabled=true`、取消按钮文案「取消中…」、`toast('正在取消本次请求…', false)`）→ 流 abort 收尾后 `finally` 仅在当前请求序号仍为锁持有者的 `id` 时清除 `chatActionRuns` 并 `render()` → 回 `idle`（解锁、toast「已取消本次请求」非 error 类）；
  - `running` → 正常完成 → `idle`（写结果 + `render()` + 成功 toast）；`running` → 非取消异常（如 503/500）→ `idle`（error toast + 解锁）；
  - 禁止迁移：同 key 在 `running`/`canceling` 未清锁前拒绝二次派发（防重入）；旧请求迟到 `finally` 不得删除新一代锁（序号守卫）。
- **后端并发池状态**：`foreground` 与 `background` 各自独立 `_ChatPoolSemaphore` 与 `active` 时间栈；`acquire`（非阻塞获取许可并记录开始时间）→ `release`（`_slots` 幂等只还一次许可并移除对应时间记录，恢复空位）；池满直接抛 503 `CHAT_CAPACITY_EXCEEDED` 不改变另一池计数。`ChatStreamHandle.close()` 在 `_close_lock` 内先置 `_closed=True` 再放锁执行 `_close_stream_resources` 与 `_slots.release()`，保证并发/重复 `close()` 不会双还信号量或重复关闭已释放资源。
- **资产阶段终态状态迁移**：
  - `stopStage`（自动 120s 与手动 `stopStage`）：`running` →（`/cancel` 单写 `expected_version=V` 成功）→ `cancelled`（后端不可重启终态，符合 `stopStage` 既有语义）；若先被其他写方改版本，`stopStage` 的 409 分支重置 `stopRequested=false` 并走 `recoverStageVersionConflict`（该路径仅在真实外部版本冲突时触发，不再由 `generateAssets` 并发制造假冲突）。
  - 「取消本次请求」按钮：`running` →（`/complete` 单写 `status='failed'` 成功）→ `failed`（后端 `start_stage` 允许 `failed`/`pending` 重启，保证用户取消后还能重新生成；而 `cancelled` 会被后端 409 拒绝重启，这正是 S1 选择 `failed` 的业务意图，已写入代码注释）。

### 8.3 受影响副作用清单

- **网络副作用（本轮新增/强化）**：客户端断连、任务取消或流结束关闭时，后端现在会**主动**对上游 HTTP 连接底层 socket 先执行 `shutdown(SHUT_RDWR)` 再 `close()`（通过 `handle.close()` → `_close_stream_resources`）。这只作用于本次请求自身持有的 httpx `response`/`client` 底层 socket（有界对象图遍历只匹配 `socket.socket` 类型，`OSError` 忽略），不触碰其他请求或其他池的连接。前端点击「取消本次请求」执行 `AbortController.abort()` 关闭浏览器到后端的 SSE 连接。
- **并发与锁副作用**：池容量上限从硬编码 2 改为前台默认 4（1–32 可配）、后台默认 2（1–16 可配），通过进程内信号量与 `_meta_lock` 元数据锁实现；`_close_lock` 仅保护 `_closed` 标志的临界区（在锁内完成置位后即释放锁再做 I/O 关闭，避免持锁阻塞其他线程 `close` 调用）——注：`chat.py:1000` 实现为 `with self._close_lock: if self._closed: return; self._closed = True`，缩进退出 `with` 后再执行 `_close_stream_resources` 与 `_slots.release()`（第 1005–1006 行在锁块外），并发线程第二个进入者看到 `_closed=True` 立即返回，不会重复释放信号量。
- **前端持久化副作用**：`localStorage` 工作台的 `scriptOutput`、`history`、`shots`、`assets` 只在非取消正常成功路径写入；取消与迟到路径不写入这些字段，但 `remember` 前的正常历史记录逻辑未变；资产取消路径调用 `loadPipelines()` 仅回读服务端流水线状态同步本地视图，不直接改写远端数据库状态。
- **无新增**子进程常驻、无磁盘锁文件、无数据库 schema 或持久化格式变更、无环境变量写回、无后台任务队列或定时任务新增（仅沿用原有 120s `autoStopTimer`）。
- **删除或 skip 的旧断言**：**无**。未修改任何既有测试文件；`tests/contracts/settings/test_qin_773_chat_concurrency_pools.py` 为本票新建文件，原有 16 项断言全部保留，净增 8 项；`tests/frontend/qin-773-episode-action-reentry-abort.test.mjs` 原有 12 项全部保留，扩至 19 pass；`node-files.txt` 仅 +1 行登记；`cleanroom_admission_metadata.json` 零改动。

### 8.4 GW-DoD §4.6 返工回复（对应 R1 评论与 QA R1 报告）

- **修的是哪一条不变量（不是笼统「评论第 N 点已改」）**：
  1. 不变量 A（AC1/AC2 断连资源生命周期一致性）：**任何使客户端到后端 SSE 流终止的事件（客户端 TCP FIN/RST、ASGI `http.disconnect`、外层任务取消、上游 EOF/写异常、正常结束）都必须在有界时间（<2s）内同步触发 `handle.close()` 的幂等收尾，先打断底层上游 socket `recv` 再归还对应池信号量许可，使得下一次前台请求不会看到被死连接占用的「幽灵槽位」**。前端解锁提示「已取消」必须与后端槽位释放、上游连接关闭同步成立。
  2. 不变量 B（资产停止阶段单一写入方 / CAS 版本单调不变量）：同一资产运行实例的阶段取消收尾只能有**一个**写请求到达服务端——`stopStage`（120s 自动停止与手动 `stopStage`）唯一通过 `/cancel` 推进版本与终态，`generateAssets` 内部 abort reject 的 catch 不再对 `run.stopRequested` 补写 `/complete`；外部「取消本次请求」按钮是唯一允许单写 `/complete`（`status='failed'`）的外部取消来源。
- **这条不变量覆盖了哪些入口、每个入口如何验证**：
  - 不变量 A 覆盖入口及验证：
    1. `/api/chat`（SSE，`agent=false`）：真实 uvicorn + 原始 TCP `fin` 与 `rst` 参数化测试（<2s 槽位归 0、上游 socket 关闭）+ 4 次混合 FIN/RST 后第 5 次 `/api/chat`（`stream:false`）200 测试；真实浏览器 E2E 第 4 轮取消后第 5 次 `/api/chat` 显式探针 200。
    2. `/api/chat/agent`（SSE，`agent=true`）：真实 uvicorn `fin`/`rst` 参数化测试 + 连续 4 次断连后第 5 次请求 200 测试；真实页面「送审」4 轮真实点击取消 E2E（上游打开流每轮归零、上游 TCP 主动关闭 114/103/78/80ms）。
    3. ASGI 层 `http.disconnect` 消息入口（覆盖所有经 `_stream_chat` 的路由在 ASGI 服务推送断连消息时的行为）：`test_asgi_http_disconnect_releases_slot_without_manual_generator_close`（验证槽位 <2s 归零、协程 3s 内退出、上游 socket <2s 关闭）。
    4. 流任务外层取消入口（如 Starlette `BaseHTTPMiddleware` 取消内层任务）：`test_stream_task_cancellation_releases_slot_without_manual_generator_close`（`task.cancel()` 后任务 2s 内退出、槽位释放、上游 socket 2s 内关闭）。
    5. 正常完成与上游异常入口：原有 `chat.py` 同步 `finally` 与 `events()` `finally: self.close()`、建连异常清理路径保留，并在最终 HEAD 窄测 `581 passed` 与 24 项池测试中验证。
    6. 每个入口的反证：删除路由 `_stream_chat` 的主动断连收口（退回原生 `StreamingResponse`）后上述 8 项全部变红（反证 R2-1），证明路由层收口是不可或缺的关键接线。
  - 不变量 B 覆盖入口及验证：
    1. `ensureAssetRun` 120s `autoStopTimer` 真实定时回调（以及汇聚到同一 `stopStage` 的 `syncAssetPolling`/`pollAssetStage` 120s 分支）：严格 CAS + 8ms 延迟桩在两种到达顺序下断言仅 1 次 `/cancel`、0 次 `/complete`、0 红错 toast。
    2. 手动 `stopStage`（`[data-stage-stop]` 事件委托）：同样两种到达顺序 1 次 `/cancel`、0 `/complete`、0 红错。
    3. 「取消本次请求」按钮外部 signal（`externalSignal`）：单独专项断言 3 个子请求全 abort、0 次 `/cancel`、恰 1 次 `/complete`（`failed`）、非报错提示、可重试。
    4. 反证：把 `run.stopRequested` 重新并入 `completeStage` 分支后，4 个停止并发子用例 + 2 个父 test 必红（反证 R2-2），恢复后 19 pass。
- **是否出现新的共享入口或新的副作用（须补设计表并给链接）**：
  - **新的共享入口**：**无新增对外共享入口**——未新增任何路由、API 端点、前端导出函数、事件或定时任务；`_DisconnectStreamingResponse` 是 `_stream_chat` 函数内部的局部类（外部不可导入，仅包装该函数原本就返回的 SSE 响应），`_shutdown_stream_sockets` 是 `chat.py` 内部私有函数（下划线前缀，仅被同文件 `_close_stream_resources` 调用）。
  - **修改的既有共享边界与副作用变化**：修改了既有共享内部函数 `_stream_chat`（白名单外文件，已按 PM 方案 A 事前扩权）的流式响应生命周期副作用，以及 `chat.py` `_close_stream_resources` 关闭顺序（close 前增加对底层 socket 的 `shutdown(SHUT_RDWR)`）。
  - **设计表与扩权链接说明**：票面 Issue #1092 原文明确「是否高风险：否」「设计表要求：无」（R1 §一与 §五 S3 均认可票面豁免设计表，S3 仅指出「持久化 · 恢复」勾选文字与高风险定义的张力属建票措辞口径，建议 PM 后续建票规范）。因此本票原无强制设计表栏；为完整透明起见，本节（8.1–8.4）即为全部共享内部入口、状态迁移、副作用及扩权边界的完整清单，权威 PM 扩权记录与边界裁决链接为：
    - Issue 正文「可改文件」扩权条目：https://github.com/qinxuedong/Gods-Workbench/issues/1092 （见正文 `## 可改文件` 一节「PM 扩权补充（2026-12-23）」条目）
    - PM 方案 A 裁决评论链接：https://github.com/qinxuedong/Gods-Workbench/issues/1092#issuecomment-7997969762
    - 开发方案 A/B 提请与范围说明评论：https://github.com/qinxuedong/Gods-Workbench/issues/1092#issuecomment-7997728939

## 9. 建议项 S1–S3 与范围外存量问题处置（不混入本票改动）

### 9.1 审核与 QA 非阻断建议项回应

- **S1（取消落 `failed` 的设计意图与 `auraTrace` 记录）**：
  - 已在 `episode-pipeline.js:2479` `generateAssets` catch 单行内注释写明「`stopStage` 由 `/cancel` 单一写入终态；仅『取消本次请求』按钮来源落 `failed`（避免后端 `cancelled` 终态不可重启）」，并在 PR 正文与第 8.2 节明确说明选择 `failed` 是为避开后端 `cancelled` 不可重启限制。
  - `callTextAgent` 在 signal 已 abort 时仍记录 `auraTrace(..., 'failed', ...)`（`:2358` 附近）：审核明确标为「非本轮要求」，本轮保持原状未改（避免超出本票目标扩散遥测口径变更）。
- **S2（补全 PR 正文 §4.4 调用方清单与 `complete_messages` docstring 默认池口径）**：已在 §8.1 补全 `gw/api/agent_integration.py:201` 与 `gw/api/routes_settings.py:663` 并给出各自归前台的语义理由；同时如实指出 `chat.py:542` docstring 写「供受信任的后台Agent使用」但签名默认 `pool: str = FOREGROUND_POOL`（`:539`），导致未显式传参的 `agent_integration.py:201` 实际占用前台池。Cut AC2 仅强制要求 `video_descriptions.py` 走后台池，故本票不强改 `agent_integration.py` 的池归属；建议 PM 裁决该 docstring 与默认池是否需另开债票对齐。
- **S3（Cut「持久化 · 恢复」适用勾选与高风险定义张力）**：已在 §8.4 引用原设计表豁免说明与 PM 扩权边界。建议 PM 后续建票将「内存信号量/并发槽位恢复」归入「进程 · 并发」或单独写明内存资源恢复豁免口径，避免被 `GW-DoD-v1` §3.1 第 4 条机械推导为高风险持久化票（本票未修改 `USER-STORIES.md`、`ROADMAP.md` 或 Issue 原始风险勾选）。

### 9.2 已核实在 `origin/master` 原样存在的范围外存量问题（本票不改，建议 PM 另开债票）

1. **前后端阶段状态词表与启动顺序断层**（R1 §5.2 与 QA §六.2 共同指出）：
   - 前端 `episode-pipeline.js` 使用 `queued` / `succeeded` / `canceled`（`statusText` `:80`、`startStageIfNeeded` `:2244`），`completeStage`（`:2246`）默认发送 `status: payload.status || 'succeeded'`；而后端 `gw/episode_pipeline/repository.py` 词表为 `pending` / `running` / `completed` / `cancelled` / `failed`，`complete_stage` 只收 `completed`/`failed`（前端默认 `'succeeded'` 会 400 `INVALID_REQUEST`），`start_stage` 拒绝 `cancelled`/`completed` 重启（`pending`/`failed` 可启动）；`startStageIfNeeded` 不含对后端 `pending` 词表的兼容处理（全新 `pending` 阶段未先 `start_stage` 直接 `complete` 会 409「阶段尚未启动，不能直接完成」）。
   - 均经 `git show origin/master` 核实存在于基线对应行、不在本票 diff hunk 内。本票新增代码显式传 `'failed'` 并避开 `stopStage` 的 `cancelled` 重启陷阱；未越权重写全局词表（需前后端契约统一治理，另开债票）。
2. **视频描述 `timeout_seconds=60` 触发 400（QA §六.1）**：`video_descriptions.py` 调用 `complete_messages` 传 60s，而 `_allow_derived_timeout=False` 时上限为 `int(TIMEOUT_SECONDS)=30`，进池前报 400 `INVALID_REQUEST`。经 `origin/master` 核实为基线原样存在（本票只在该调用后加 `pool="background"` 参数，未改 `timeout_seconds`）。建议 PM 另开基线修复票。
3. **`storyboardSubStep` 恒为 1 导致部分分镜子步骤按钮默认不渲染（QA §六.3）**：`episode-pipeline.js` L51 初始化后无赋值语句，`[data-storyboard-substep]` 无 click 处理，导致 `shotsSplit`/`storyboardReview` 部分入口在默认子步骤下不渲染（基线原样，不在本票 diff hunk）。前端 `CHAT_LOCK_GROUPS` 与代码层已完整覆盖这些函数入口（R1 代码核查确认「除定义外仅在 `handleChatActionClick` 被调用，无锁外遗漏入口」），实际 UI 入口的显示由子步骤切换决定。

## 10. 范围外失败与中间提交失败说明

1. **票面外已知基线偶发（保留首轮记录，按 `ticket-workflow.md` §7.8.a 三步判定归档）**：
   - **用例名**：`tests/contracts/assets/test_qin_694_type_chips_narrow_layout.py::test_shell_wheel_scrolls_row_and_never_drags_list[724展开]`
   - **所属分片 / Job**：`Python contracts shard b-assets-browser-2`，CI Run [`51363116386`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51363116386) 首次尝试 Job `158688301677`（该 attempt 为 `1 failed, 42 passed in 232.37s`，其余 9 个 CI job 与 CLA 首跑即全部通过）。
   - **失败摘要**：`playwright._impl._errors.TimeoutError: Frame.wait_for_function: Timeout 10000ms exceeded.`，位于测试自身执行 `frame.evaluate("... remove()")` 删除测试态账号浮层 `.asset-review-layer` 后等待 `!document.querySelector('.asset-review-layer')`（`test_qin_694_type_chips_narrow_layout.py:506`）——测试等待逻辑与被异步重绘重新插入的浮层存在竞态，与本票剧集对话/并发池代码无关（`test_qin_694` 与相关页面均不在本票可改文件内）。
   - **单独复跑命令与结果**：
     1. 本地隔离单独复跑该用例全部参数：`pytest tests/contracts/assets/test_qin_694_type_chips_narrow_layout.py::test_shell_wheel_scrolls_row_and_never_drags_list -q` → **`3 passed in 13.81s`（退出码 0）**，含 `724展开` 通过。
     2. CI 仅重跑失败项：`gh run rerun 51363116386 --repo qinxuedong/Gods-Workbench --failed` → 第 2 次尝试 `b-assets-browser-2` `success`（job `158693018383`），该 Run 总体 `conclusion=success`。
   - **结论与后续**：符合 §7.8.a「单独复跑通过 → 视为偶发（如长跑资源耗尽、浏览器时序），继续交付」。**最终 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 的 CI Run [`51372985360`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51372985360) 首次运行即 10/10 全部 `success`**，`b-assets-browser-2` 首跑通过（job `158722478386`），无票面外失败。
2. **中间提交 `fc7e8c2b` 的 CI 失败（本票自身跨平台问题，非范围外失败，已闭环）**：
   - Run [`51369155938`](https://github.com/qinxuedong/Gods-Workbench/actions/runs/51369155938)（job `158709212438` `Python contracts shard c-agent-settings-godcanvas-auth`，`1389 passed, 5 failed`）：失败全部在本票新增的 5 个真实断连用例（4 个上游 socket `peer_closed_times` 未在 2s 内出现关闭 + 1 个 ASGI 断连任务 3s 超时），是 Linux `close()` 不唤醒 `recv()` 的跨平台行为差异所致，属于本票自身代码缺陷在 Linux 暴露的正常迭代。
   - 已通过 `gw/settings/chat.py` `_shutdown_stream_sockets`（`close` 前 `shutdown(SHUT_RDWR)`）在提交 `58a3b5fd` 修复；经本机 Windows 24/24、窄测 581 passed、WSL 真实 Linux 8/8 以及最终 GitHub Linux CI Run `51372985360`（shard c 成功，10/10 全绿）三重验证闭环。

## 11. 证据文件清单与本证据分支纪律

本目录文件（全部位于独立分支 `qin-773-evidence` 的 `qa-evidence/QIN-773/`，**不含任何业务代码、不合并入 PR 分支**，故不触碰主分支二进制准入白名单）：

| 文件 | 内容说明 |
|---|---|
| `report.md` | 本报告（绑定最终代码 HEAD `58a3b5fd5565d0f83172fe2443b6a331d3c2156c` 的完整 R2 复审证据与返工回复） |
| `verification-summary.json` | 机器可读核验摘要：窄测/ruff/卫生/CI 命令与退出码、PM 扩权记录、WSL Linux 预验、3 个最终 HEAD 反证原文 diff 与退出码、19 张 PNG 尺寸与 SHA-256 清单 |
| `e2e-r2-results.json` | 最终 HEAD 真机浏览器连续 4 轮取消 + 第 5 次送审 86 分落审阅区 + 显式非流式探针完整结果（`passed=true`） |
| `four-width-results.json` | 最终 HEAD 8 格（4 宽 × 2 主题）三态计算样式/几何/`canceling` 截图前后回读、300/2000ms 慢窗口与迟到丢弃持久化冷读结果（`allPassed=true`） |
| `QIN-773-{dark,light}-{724,900,1440,1920}-{running,canceling}.png`（16 张） | 8 格 `running` 与 CDP 断点真实 `canceling` 截图（16/16 SHA-256 与 JSON 一致） |
| `QIN-773-dark-1440-late-discarded-toast.png`（1 张） | 迟到字节丢弃场景的非错误「已取消本次请求」toast 截图 |
| `QIN-773-r2-e2e-5th-review-card.png`、`QIN-773-r2-e2e-5th-review-score.png`（2 张） | 第 5 次真实 UI 送审成功落 86 分审阅结果面板与成功 toast 截图 |

- 历史 R1 证据（基线 `41458ed9…`）仍完整保留在证据分支固定历史提交 `9985a5ef28aa4f09a9b23beeb4a1ed2bad423fe2` 中（例如 `https://github.com/qinxuedong/Gods-Workbench/blob/9985a5ef28aa4f09a9b23beeb4a1ed2bad423fe2/qa-evidence/QIN-773/report.md`），历史评论中的 commit 固定链接均不受影响。
- 流程纪律声明：编码 Agent **不打也不删** `审核通过` / `QA通过` 标签，不改动 `QA`、`审核` 标签，不加 `blocked`；按标签规范在推送修复并备齐证据后移除 Issue `needs-fix`、将 Project 3 Status 设为 `In Review`，在 Issue #1092 下评论 PR 链接与最终提交 SHA 提请 R2 独立审核与 QA 验收；**绝不自行执行 `gh pr merge` 或 `flow_manager.py merge`**，也不代调已暂停的 PM 通知/轮询端点。交付后停止，不自行领取下一票。
