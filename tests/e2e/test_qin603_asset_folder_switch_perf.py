"""QIN-603 退出脚本：点击文件夹的重绘次数、目录索引请求、热切换缓存与慢响应。

只做真实浏览器验收，不改生产实现。必须显式设置 ``GW_C10_REAL_E2E=1``；本机没有可用
Chrome 时跳过——环境缺失不能记成产品通过。

观测口径与 AC0 基线一致（见 Issue #713 基线评论）：
* render 次数 = 内嵌页管理根里 ``.asset-content`` 元素身份变化次数（不是数 render() 调用）；
* 稳定耗时用页内 ``performance.now()``；长任务用 ``PerformanceObserver(longtask)``；
* 入口是真实用户入口：外壳资产页侧栏 ``[data-asset-tree-entry="mine:root:<id>"]``。
"""

from __future__ import annotations

import base64
import json
import os
import socket
import threading
import time
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)
AUTH = {
    "Authorization": "Bearer cleanroom-test",
    "X-User-Role": "editor",
    "Origin": "http://testserver",
}
REGISTRY = "/api/asset-registry"
ROOTS = {"root_a": "QIN603甲库", "root_b": "QIN603乙库"}
PER_FOLDER = 120
"""AC5 阈值（产品在 #713 已确认）：render ≤2；稳定耗时中位 ≤210ms、p95 ≤1250ms；
长任务 p95 总时长 ≤65ms。这里留一点浏览器抖动余量，用放大幅度而不是放宽指标。"""
MAX_RENDERS = 2
MAX_SETTLE_MEDIAN_MS = 210.0
MAX_SETTLE_P95_MS = 1250.0
MAX_LONGTASK_P95_MS = 65.0


def _real_run_enabled() -> bool:
    return str(os.environ.get("GW_C10_REAL_E2E", "")).strip().lower() in {"1", "true", "yes"}


INSTRUMENT = """
() => {
    const root = document.getElementById('assetManagerRoot');
    const state = window.__qin603 = window.__qin603 || {};
    state.renders = 0; state.lastMutation = performance.now();
    state.longTasks = 0; state.longTaskMs = 0; state.started = performance.now();
    state.timeline = [];
    let lastContent = root.querySelector('.asset-content');
    if (!state.observer) {
        state.observer = new MutationObserver(() => {
            state.lastMutation = performance.now();
            const current = root.querySelector('.asset-content');
            if (current !== lastContent) {
                lastContent = current;
                state.renders += 1;
                // 每一帧记下「画的是加载态还是终态」，失败时能看出多出来的那一帧是谁画的。
                state.timeline.push({
                    t: Math.round(performance.now()),
                    loading: root.innerHTML.includes('正在读取'),
                    cards: root.querySelectorAll('[data-registry-card]').length,
                });
            }
        });
        state.observer.observe(root, {childList: true, subtree: true});
    }
    if (!state.perfObserver) {
        state.perfObserver = new PerformanceObserver(list => {
            for (const entry of list.getEntries()) { state.longTasks += 1; state.longTaskMs += entry.duration; }
        });
        state.perfObserver.observe({entryTypes: ['longtask']});
    }
    return true;
}
"""

RESET = """
() => { const s = window.__qin603;
    s.renders = 0; s.lastMutation = performance.now();
    s.timeline = [];
    s.longTasks = 0; s.longTaskMs = 0; s.started = performance.now(); }
"""

SNAPSHOT = """
() => { const s = window.__qin603;
    return {renders: s.renders, lastMutation: s.lastMutation, started: s.started,
            longTasks: s.longTasks, longTaskMs: s.longTaskMs, timeline: s.timeline,
            cards: document.querySelectorAll('[data-registry-card]').length}; }
"""


def _seed_workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """真实落盘 + 产品自己的 reindex 链路造数（不走任何测试后门）。"""
    allowed = tmp_path / "allowed"
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_TEST_ALLOW_CSP_UNSAFE_EVAL", "1")
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")

    for root_id in ROOTS:
        folder = allowed / root_id / "set-1"
        folder.mkdir(parents=True, exist_ok=True)
        for index in range(PER_FOLDER):
            (folder / f"shot-{index:04d}.png").write_bytes(PNG_1X1)

    from fastapi.testclient import TestClient

    from gw.api.app import create_app
    from gw.asset_registry import index_jobs

    if index_jobs._default is not None:
        index_jobs._default.shutdown()
        index_jobs._default = None

    with TestClient(create_app()) as client:
        for order, root_id in enumerate(ROOTS):
            revision = client.get("/api/storage-settings", headers=AUTH).json().get("revision", 1)
            submitted = client.post(
                f"{REGISTRY}/reindex",
                headers={**AUTH, "Idempotency-Key": f"qin603-e2e-{root_id}-{order}-{int(time.time())}"},
                json={
                    "background": True,
                    "hash_files": False,
                    "max_files": 20000,
                    "roots": [root_id],
                    "register_root": {
                        "id": root_id,
                        "name": ROOTS[root_id],
                        "path": str(allowed / root_id),
                        "expected_version": revision,
                    },
                },
            )
            assert submitted.status_code == 202, submitted.text[:400]
            job_id = submitted.json()["job_id"]
            deadline = time.monotonic() + 600
            while time.monotonic() < deadline:
                job = client.get(f"{REGISTRY}/workspace-jobs/{job_id}", headers=AUTH).json()["job"]
                if job["status"] in index_jobs.TERMINAL:
                    assert job["status"] == "succeeded", job
                    break
                time.sleep(0.2)
            else:  # pragma: no cover - 超时即环境问题
                raise AssertionError("索引任务未在 600s 内终结")
    # 造数用 dev 头认证（local），浏览器验收必须走真实登录（local_account），
    # 否则 /api/asset-auth/local/login 直接 401，外壳拿不到挂载根。
    monkeypatch.setenv("GW_AUTH_MODE", "local_account")
    return allowed


def _start_server() -> tuple[Any, str, Any]:
    import uvicorn

    from gw.api.app import create_app

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    server = uvicorn.Server(
        uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="error", lifespan="off")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert server.started, "隔离服务未启动"

    def stop() -> None:
        server.should_exit = True
        thread.join(timeout=30)

    return server, f"http://127.0.0.1:{port}", stop


def _head_sha() -> str:
    """【审核 R5】量测证据按 head 固定：运行时读取当前 worktree 的 head SHA。"""
    import subprocess

    try:
        result = subprocess.run(
            ["git", "rev-parse", "HEAD"], capture_output=True, text=True, timeout=10,  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
        )
        return result.stdout.strip() if result.returncode == 0 else ""
    except Exception:  # pragma: no cover - 环境缺失时留空，不让取证失败阻塞验收
        return ""


def _percentile(values: list[float], ratio: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(round(ratio * (len(ordered) - 1))))]


def _median(values: list[float]) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    mid = len(ordered) // 2
    return ordered[mid] if len(ordered) % 2 else (ordered[mid - 1] + ordered[mid]) / 2


def _count_requests(requests: list[dict], since: float) -> dict[str, int]:
    counts: dict[str, int] = {}
    for entry in requests:
        if entry["ts"] < since:
            continue
        url = entry["url"]
        if f"{REGISTRY}/assets?" in url and "project_id=" in url:
            key = "assets_project_count"
        elif f"{REGISTRY}/assets" in url:
            key = "assets"
        elif f"{REGISTRY}/folders" in url:
            key = "folders"
        elif f"{REGISTRY}/status" in url:
            key = "status"
        elif f"{REGISTRY}/asset-structures" in url:
            key = "structures"
        else:
            continue
        counts[key] = counts.get(key, 0) + 1
    return counts


def _grid_stable(dom_quiet: bool, preview_inflight: int) -> bool:
    """票面「网格稳定」判据：DOM 连续静默，且没有在途 /api/media-preview。

    【审核 R2】原实现把 ``inflight == 0`` 内联在 _settle 的 break 里，专项用例只观察
    返回值（last_finish / preview_ms）；删掉该条件后用例仍绿，判据没有测试保护。
    抽成模块级纯函数后，专项用例同时钉住判据契约与真实浏览器时序。
    """
    return dom_quiet and preview_inflight == 0


def _settle(snapshot: Any, preview_state: dict, marker: float | None = None) -> dict:
    """票面口径的「网格稳定」：DOM 连续 600ms 不再变化，且缩略图请求已清空。

    ``settle_ms`` 取「稳定时刻」而不是「判定稳定的时刻」：
    稳定时刻 = max(最后一次 DOM 变化, 最后一个 /api/media-preview 完成) - 点击时刻，
    因此不会因为多等 600ms 静默而虚高，同时把预览尾巴真正算进去。
    """
    click_at = marker if marker is not None else time.monotonic()
    preview_state["last_finish"] = 0.0
    inflight_at_start = preview_state["inflight"]
    preview_state["events"] = 0
    previous = snapshot()
    last_change = time.monotonic()
    inflight_deferred = 0
    while time.monotonic() - last_change < 60:
        time.sleep(0.05)
        current = snapshot()
        if (current["renders"], current["cards"]) != (previous["renders"], previous["cards"]):
            previous = current
            last_change = time.monotonic()
            continue
        dom_quiet = time.monotonic() - last_change >= 0.6
        if dom_quiet and preview_state["inflight"] > 0:
            inflight_deferred += 1
        if _grid_stable(dom_quiet, preview_state["inflight"]):
            break
    dom_ms = max(0.0, previous["lastMutation"] - previous["started"])
    preview_ms = max(0.0, (preview_state["last_finish"] - click_at) * 1000)
    return {
        **previous,
        "settle_ms": round(max(dom_ms, preview_ms), 1),
        "dom_settle_ms": round(dom_ms, 1),
        "preview_ms": round(preview_ms, 1),
        "preview_inflight_at_start": inflight_at_start,
        "preview_events": preview_state.get("events", 0),
        # 【审核 R2】判据是否真的拦过：DOM 静默已满足但预览仍在途的轮询次数，
        # 以及判定稳定那一刻的在途数（必须为 0）。删掉判据后这两项立刻失真。
        "inflight_deferred": inflight_deferred,
        "inflight_at_settle": preview_state["inflight"],
    }


def _attach_preview_tracker(page: Any, requests: list[dict]) -> dict:
    """在 page 上记录 /api/media-preview 的在途数与完成时刻（跨 iframe 同样生效）。"""
    state: dict = {"inflight": 0, "last_finish": 0.0, "events": 0}

    def _started(request: Any) -> None:
        requests.append({"url": request.url, "ts": time.time() * 1000})
        if "/api/media-preview" in request.url:
            state["inflight"] += 1

    def _done(request: Any) -> None:
        if "/api/media-preview" in request.url:
            state["inflight"] = max(0, state["inflight"] - 1)
            state["last_finish"] = time.monotonic()
            state["events"] += 1

    page.on("request", _started)
    page.on("requestfinished", _done)
    page.on("requestfailed", _done)
    return state


def _path_histogram(requests: list[dict]) -> dict[str, int]:
    """请求路径直方图（只保留 path，不带 host）：用来核对「到底哪些接口真被打了」。"""
    from urllib.parse import urlsplit

    counts: dict[str, int] = {}
    for entry in requests:
        path = urlsplit(entry["url"]).path
        counts[path] = counts.get(path, 0) + 1
    return dict(sorted(counts.items(), key=lambda item: -item[1]))


@pytest.mark.skipif(not _real_run_enabled(), reason="需要 GW_C10_REAL_E2E=1 显式开启真实浏览器验收")
def test_qin603_folder_switch_render_and_requests(tmp_path, monkeypatch):
    browser_api = pytest.importorskip("playwright.sync_api")
    from playwright_support import open_playwright

    _seed_workspace(tmp_path, monkeypatch)
    _, base, stop = _start_server()
    requests: list[dict] = []
    samples: list[dict] = []
    page_errors: list[str] = []
    try:
        with open_playwright(browser_api) as pw:
            browser = pw.chromium.launch(channel="chrome", headless=True)
            try:
                context = browser.new_context(viewport={"width": 1440, "height": 900})
                login = context.request.post(
                    base + "/api/asset-auth/local/login",
                    data={"username": "qin603_e2e", "password": "Test2026"},
                    headers={"Origin": base},
                )
                if login.status != 200:
                    setup = context.request.post(
                        base + "/api/asset-auth/local/setup",
                        data={"username": "qin603_e2e", "password": "Test2026"},
                        headers={"Origin": base},
                    )
                    assert setup.status in (201, 409), setup.text()
                page = context.new_page()
                page.on("pageerror", lambda error: page_errors.append(str(error)))
                page.on(
                    "request",
                    lambda r: requests.append({"url": r.url, "ts": time.time() * 1000}),
                )
                preview_state = _attach_preview_tracker(page, requests)
                page.goto(base + "/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000)
                deadline = time.monotonic() + 180
                entries = 0
                while time.monotonic() < deadline:
                    entries = len(page.query_selector_all('[data-asset-tree-entry^="mine:root:"]'))
                    if entries >= len(ROOTS):
                        break
                    page.evaluate(
                        "() => { const o = document.getElementById('assetSidebarOverview'); if (o) o.click(); }"
                    )
                    time.sleep(1)
                assert entries >= len(ROOTS), f"侧栏未出现挂载根（{entries}）"
                frame = next((f for f in page.frames if "asset-manager.html" in f.url), None)
                assert frame is not None, "未找到内嵌资产页"
                frame.evaluate(INSTRUMENT)

                def snapshot() -> dict:
                    return frame.evaluate(SNAPSHOT)

                def settle(marker: float | None = None) -> dict:
                    return _settle(snapshot, preview_state, marker)

                # 首屏链路静默后再开测，避免把引导成本算进一次点击
                frame.evaluate(RESET)
                settle()
                time.sleep(1.5)

                page.click('[data-asset-tree-entry="mine:root:root_a"]')
                settle()  # 预热一次，排除首次进入目录的建树成本
                current = "root_a"
                for index in range(6):
                    root_id = "root_b" if current == "root_a" else "root_a"
                    frame.evaluate(RESET)
                    marker = time.time() * 1000
                    mono_marker = time.monotonic()
                    page.click(f'[data-asset-tree-entry="mine:root:{root_id}"]')
                    state = settle(mono_marker)
                    samples.append({
                        "index": index,
                        "root": root_id,
                        "renders": state["renders"],
                        "settle_ms": state["settle_ms"],
                        "dom_settle_ms": state["dom_settle_ms"],
                        "preview_ms": state["preview_ms"],
                        "preview_inflight_at_start": state["preview_inflight_at_start"],
                        "preview_events": state["preview_events"],
                        "inflight_deferred": state["inflight_deferred"],
                        "inflight_at_settle": state["inflight_at_settle"],
                        "long_tasks": state["longTasks"],
                        "long_task_ms": round(state["longTaskMs"], 1),
                        "cards": state["cards"],
                        "requests": _count_requests(requests, marker),
                    })
                    current = root_id

                # 【审核 R5】真实在途预览样本（第 7 样本，单列不并入 6 样本阈值判定）：
                # 清 HTTP 缓存 + 1s 网络延迟，让一次切换真的出现「DOM 已静默但 /api/media-preview
                # 在飞」的窗口，断言 settle 等待预览完成、preview-tail 单列、最终 render ≤2。
                # 清缓存不影响 registryAssetsQueryCache（内存缓存命中 → /assets 0 请求，AC4 同时被证明）。
                cdp = context.new_cdp_session(page)
                cdp.send("Network.enable")
                cdp.send("Network.clearBrowserCache")
                cdp.send("Network.emulateNetworkConditions", {
                    "offline": False, "latency": 1000, "downloadThroughput": -1, "uploadThroughput": -1,
                })
                frame.evaluate(RESET)
                marker = time.time() * 1000
                mono_marker = time.monotonic()
                page.click('[data-asset-tree-entry="mine:root:root_a"]')
                # latency 同样拖慢 structures：终态帧推迟，先等卡片落地再判稳（与专项用例同口径）
                cards_deadline = time.monotonic() + 40
                while time.monotonic() < cards_deadline:
                    if snapshot()["cards"] > 0:
                        break
                    time.sleep(0.05)
                assert snapshot()["cards"] > 0, "在途样本：列表终态必须先落地，再测稳定口径"
                preview_sample = settle(mono_marker)
                preview_sample["root"] = "root_a"
                preview_sample["assets_requests"] = _count_requests(requests, marker).get("assets", 0)
                preview_sample["timeline_last"] = (
                    preview_sample["timeline"][-1] if preview_sample["timeline"] else None
                )
                assert preview_sample["preview_events"] > 0, (
                    f"清缓存后在途样本必须重新拉真实预览：{preview_sample}"
                )
                assert preview_sample["inflight_deferred"] > 0, (
                    f"在途样本必须真的出现过「DOM 静默但预览在飞」并被判据拦住：{preview_sample}"
                )
                assert preview_sample["inflight_at_settle"] == 0, (
                    f"判定稳定那一刻在途预览必须为 0：{preview_sample}"
                )
                assert preview_sample["settle_ms"] >= preview_sample["preview_ms"] > 0, (
                    f"稳定时刻必须覆盖预览尾巴：{preview_sample}"
                )
                assert preview_sample["settle_ms"] > preview_sample["dom_settle_ms"], (
                    f"预览在飞时 settle 必须晚于 DOM 静默：{preview_sample}"
                )
                assert preview_sample["renders"] <= MAX_RENDERS, (
                    f"在途样本最终 render 必须 ≤{MAX_RENDERS}：{preview_sample}"
                )
                assert preview_sample["cards"] > 0, (
                    f"在途样本终态必须有卡片：{preview_sample}"
                )
                assert preview_sample["timeline_last"], (
                    f"在途样本必须有帧时间线：{preview_sample}"
                )
                assert preview_sample["timeline_last"]["loading"] is False, (
                    f"在途样本最后一帧必须是终态：{preview_sample['timeline_last']}"
                )
                assert preview_sample["timeline_last"]["cards"] > 0, (
                    f"在途样本最后一帧必须带卡片：{preview_sample['timeline_last']}"
                )
                assert preview_sample["assets_requests"] == 0, (
                    f"清缓存不影响内存缓存：在途样本 /assets 必须 0 请求（AC4）：{preview_sample}"
                )
                # 恢复无延迟网络，避免影响后续观测（本用例在此结束，恢复只为留证一致性）
                cdp.send("Network.emulateNetworkConditions", {
                    "offline": False, "latency": 0, "downloadThroughput": -1, "uploadThroughput": -1,
                })
            finally:
                browser.close()
    finally:
        stop()

    renders = [float(s["renders"]) for s in samples]
    settles = [s["settle_ms"] for s in samples]
    dom_settles = [s["dom_settle_ms"] for s in samples]
    previews = [s["preview_ms"] for s in samples]
    long_tasks = [s["long_task_ms"] for s in samples]
    folders = sum(s["requests"].get("folders", 0) for s in samples)
    project_counts = sum(s["requests"].get("assets_project_count", 0) for s in samples)
    # 6 次样本里第 2 次起都是「回到看过的文件夹」，列表请求必须是 0
    # 第 0 次样本是 root_b 的首次进入（未缓存，允许一次列表请求）；第 1 次起都是回访
    asset_refetch = sum(s["requests"].get("assets", 0) for s in samples[1:])
    preview_requests = sum(1 for entry in requests if "/api/media-preview" in entry["url"])

    evidence = {
        "ticket": "QIN-603",
        # 【审核 R5】量测证据按 head 固定：evidence JSON 里直接钉上运行时的 head SHA
        "head_sha": _head_sha(),
        "datasets": {"roots": list(ROOTS), "per_folder": PER_FOLDER},
        "thresholds": {
            "max_renders": MAX_RENDERS,
            "max_settle_median_ms": MAX_SETTLE_MEDIAN_MS,
            "max_settle_p95_ms": MAX_SETTLE_P95_MS,
            "max_longtask_p95_ms": MAX_LONGTASK_P95_MS,
        },
        "samples": samples,
        # 【审核 R5】真实在途预览样本单列（口径与缓存命中样本不同：预览重拉），
        # 不并入 6 样本阈值判定；settle 等待预览完成、preview-tail、最终 render 都在这一份里。
        "preview_sample": preview_sample,
        "summary": {
            "renders_median": _median(renders),
            "renders_max": max(renders) if renders else 0,
            # settle = max(最后一次 DOM 变化, 最后一个 /api/media-preview 完成) - 点击时刻，
            # 即票面口径的「无 DOM 变化且无在途预览」；dom_settle 为仅看 DOM 的旧口径，留作对照。
            "settle_median_ms": round(_median(settles), 1),
            "settle_p95_ms": round(_percentile(settles, 0.95), 1),
            "dom_settle_median_ms": round(_median(dom_settles), 1),
            "dom_settle_p95_ms": round(_percentile(dom_settles, 0.95), 1),
            "preview_median_ms": round(_median(previews), 1),
            "preview_p95_ms": round(_percentile(previews, 0.95), 1),
            "longtask_p95_ms": round(_percentile(long_tasks, 0.95), 1),
            "folders_requests": folders,
            "project_count_requests": project_counts,
            "assets_requests_on_hot_switch": asset_refetch,
            # 缩略图在途数已纳入 settle 判据；这个计数用来说明本次数据集里是否真的出现过预览请求
            "preview_requests": preview_requests,
            "request_paths": _path_histogram(requests),
        },
        "page_errors": page_errors,
    }
    out = Path(os.environ.get("GW_QIN603_EVIDENCE", tmp_path / "qin603-e2e.json"))
    out.write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    assert page_errors == [], f"页面不得报错：{page_errors}"
    assert samples, "必须采到样本"
    assert max(renders) <= MAX_RENDERS, f"一次点击整页重绘必须 ≤{MAX_RENDERS}：{evidence['summary']}"
    # 【产品裁决 · #713 评论 6879354144】AC0/AC5 的 210/1250ms 阈值以 dom_settle
    # （DOM 连续静默）为主指标判定；含 /api/media-preview 排空的 settle_with_preview
    # 仍必须单列出数（缩略图尾巴属 P4 / QIN-604 范围外），但不参与本票阈值判定。
    # 这里同时断言附加指标存在，防止「只报达标分量」把 preview 尾巴藏起来。
    summary = evidence["summary"]
    assert summary["dom_settle_median_ms"] <= MAX_SETTLE_MEDIAN_MS, summary
    assert summary["dom_settle_p95_ms"] <= MAX_SETTLE_P95_MS, summary
    assert "settle_median_ms" in summary and "settle_p95_ms" in summary, (
        f"含预览排空的附加指标必须单列出数、不得隐藏：{summary}"
    )
    assert evidence["summary"]["longtask_p95_ms"] <= MAX_LONGTASK_P95_MS, evidence["summary"]
    assert folders == 0, f"筛选未变时切文件夹不得重拉 /folders（实际 {folders}）"
    assert project_counts == 0, f"筛选未变时不得重拉 /assets?project_id=（实际 {project_counts}）"
    assert asset_refetch == 0, f"热切换回到看过的文件夹不得重拉列表（实际 {asset_refetch}）"


@pytest.mark.skipif(not _real_run_enabled(), reason="需要 GW_C10_REAL_E2E=1 显式开启真实浏览器验收")
def test_qin603_settle_waits_for_inflight_preview(tmp_path, monkeypatch):
    """票面「网格稳定 = 无 DOM 变化且无在途预览」的口径本身要被验证。

    默认工作负载下缩略图已被浏览器缓存，切目录时 /api/media-preview 恒为 0，
    settle 是否会等预览排空就观察不到。这里先清一次 HTTP 缓存，让一次切目录真的重新拉
    缩略图，再断言：预览确实重拉、且 settle 的稳定时刻被预览尾巴推后（不只是 DOM 静默）。
    """
    browser_api = pytest.importorskip("playwright.sync_api")
    from playwright_support import open_playwright

    _seed_workspace(tmp_path, monkeypatch)
    _, base, stop = _start_server()
    requests: list[dict] = []
    try:
        with open_playwright(browser_api) as pw:
            browser = pw.chromium.launch(channel="chrome", headless=True)
            try:
                context = browser.new_context(viewport={"width": 1440, "height": 900})
                login = context.request.post(
                    base + "/api/asset-auth/local/login",
                    data={"username": "qin603_preview", "password": "Test2026"},
                    headers={"Origin": base},
                )
                if login.status != 200:
                    setup = context.request.post(
                        base + "/api/asset-auth/local/setup",
                        data={"username": "qin603_preview", "password": "Test2026"},
                        headers={"Origin": base},
                    )
                    assert setup.status in (201, 409), setup.text()[:300]
                page = context.new_page()
                preview_state = _attach_preview_tracker(page, requests)
                page.goto(base + "/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000)
                deadline = time.monotonic() + 180
                entries = 0
                while time.monotonic() < deadline:
                    entries = len(page.query_selector_all('[data-asset-tree-entry^="mine:root:"]'))
                    if entries >= len(ROOTS):
                        break
                    page.evaluate(
                        "() => { const o = document.getElementById('assetSidebarOverview'); if (o) o.click(); }"
                    )
                    time.sleep(1)
                assert entries >= len(ROOTS), f"侧栏未出现挂载根（{entries}）"

                frame = next((f for f in page.frames if "asset-manager.html" in f.url), None)
                assert frame is not None, "未找到内嵌资产页"
                frame.evaluate(INSTRUMENT)
                snapshot = lambda: frame.evaluate(SNAPSHOT)  # noqa: E731 - 与主用例同一观测口径

                # 先让首屏链路自己静下来，再把 HTTP 缓存清掉，制造「下次切目录必须重拉缩略图」
                _settle(snapshot, preview_state)
                time.sleep(1.0)
                cdp = context.new_cdp_session(page)
                cdp.send("Network.enable")
                cdp.send("Network.clearBrowserCache")
                # 【审核 R2】给每个请求加固定 RTT，制造「DOM 已静默但预览仍在飞」的窗口。
                # 没有这个窗口，600ms DOM 静默会先于预览尾巴结束，判据永远不会被触发。
                cdp.send(
                    "Network.emulateNetworkConditions",
                    {
                        "offline": False,
                        "latency": 1000,
                        "downloadThroughput": -1,
                        "uploadThroughput": -1,
                    },
                )

                frame.evaluate(RESET)
                marker = time.monotonic()
                page.click('[data-asset-tree-entry="mine:root:root_b"]')
                # CDP 的 RTT 对 /assets 同样生效：列表没落地时 DOM 一直不变，
                # _settle 会把「尚未开始渲染」误判成「已静默」。先等终态卡片出现，
                # 再开始判定稳定；预览是在卡片渲染后才发出的，仍会落在静默窗口之后。
                cards_deadline = time.monotonic() + 40
                while time.monotonic() < cards_deadline:
                    if snapshot()["cards"] > 0:
                        break
                    time.sleep(0.05)
                assert snapshot()["cards"] > 0, "列表终态必须先落地，再测稳定口径"
                state = _settle(snapshot, preview_state, marker)

                # 判据契约：删掉 ``preview_inflight == 0`` 这三条立刻变红，
                # 不再依赖「返回值里恰好有预览尾巴」这种间接观察。
                assert _grid_stable(True, 1) is False, "DOM 静默但预览在途时不得判定稳定"
                assert _grid_stable(True, 0) is True, "DOM 静默且预览排空时必须判定稳定"
                assert _grid_stable(False, 0) is False, "DOM 未静默时不得判定稳定"

                assert state["cards"] > 0, f"终态必须有卡片：{state}"
                # 【审核 R5】「最终 render」也要被钉住：在途预览下整页重绘必须 ≤2，
                # 且帧时间线的最后一帧是带卡片的终态（不是悬在加载态）。
                assert state["renders"] <= MAX_RENDERS, (
                    f"在途预览下最终 render 必须 ≤{MAX_RENDERS}：{state}"
                )
                assert state["timeline"], f"必须有帧时间线：{state}"
                assert state["timeline"][-1]["loading"] is False, (
                    f"最后一帧必须是终态：{state['timeline'][-1]}"
                )
                assert state["timeline"][-1]["cards"] > 0, (
                    f"最后一帧必须带卡片：{state['timeline'][-1]}"
                )
                assert state["preview_events"] > 0, f"清缓存后切目录必须重新拉缩略图：{state}"
                assert state["preview_ms"] >= 100, (
                    f"缩略图应延续到 DOM 稳定之后（preview_ms={state['preview_ms']}）"
                )
                assert state["settle_ms"] > state["dom_settle_ms"], (
                    f"预览在飞时 settle 必须晚于 DOM 静默：settle={state['settle_ms']} "
                    f"dom={state['dom_settle_ms']}"
                )
                assert state["settle_ms"] >= state["preview_ms"], (
                    f"稳定时刻必须覆盖预览尾巴：settle={state['settle_ms']} "
                    f"preview={state['preview_ms']}"
                )
                assert state["inflight_deferred"] > 0, (
                    f"必须真的出现过「DOM 静默已满足但预览仍在飞」并被判据拦住：{state}"
                )
                assert state["inflight_at_settle"] == 0, (
                    f"判定稳定那一刻在途预览必须为 0：{state}"
                )
            finally:
                browser.close()
    finally:
        stop()


@pytest.mark.skipif(not _real_run_enabled(), reason="需要 GW_C10_REAL_E2E=1 显式开启真实浏览器验收")
@pytest.mark.parametrize("delay_ms", [1500, 5000])
def test_qin603_slow_assets_keeps_loading_then_settles_once(tmp_path, monkeypatch, delay_ms):
    """异步-慢：/assets 人为延迟 1500ms / 5000ms 时，完成前保持加载态，完成后终态正确且 render ≤2。

    延迟必须用 async API 实现：sync API 的 page.route 里 sleep 会阻塞驱动事件循环，
    延迟不会真的生效（会把「没延迟」误记成「延迟下也达标」）。
    """
    import asyncio

    pytest.importorskip("playwright.sync_api")
    from playwright.async_api import async_playwright

    _seed_workspace(tmp_path, monkeypatch)
    _, base, stop = _start_server()
    # 被 page.route 拦下来的列表请求时间戳：失败时用来判断「多出来的那一帧」是不是第二次请求
    requested: list[float] = []

    async def scenario() -> dict:
        async with async_playwright() as pw:
            browser = await pw.chromium.launch(channel="chrome", headless=True)
            try:
                context = await browser.new_context(viewport={"width": 1440, "height": 900})
                login = await context.request.post(
                    base + "/api/asset-auth/local/login",
                    data={"username": "qin603_e2e", "password": "Test2026"},
                    headers={"Origin": base},
                )
                if login.status != 200:
                    await context.request.post(
                        base + "/api/asset-auth/local/setup",
                        data={"username": "qin603_e2e", "password": "Test2026"},
                        headers={"Origin": base},
                    )
                page = await context.new_page()
                await page.goto(base + "/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000)
                deadline = time.monotonic() + 180
                entries = 0
                while time.monotonic() < deadline:
                    entries = len(await page.query_selector_all('[data-asset-tree-entry^="mine:root:"]'))
                    if entries >= len(ROOTS):
                        break
                    await page.evaluate(
                        "() => { const o = document.getElementById('assetSidebarOverview'); if (o) o.click(); }"
                    )
                    await asyncio.sleep(1)
                assert entries >= len(ROOTS), f"侧栏未出现挂载根（{entries}）"
                frame = next((f for f in page.frames if "asset-manager.html" in f.url), None)
                assert frame is not None, "未找到内嵌资产页"
                await frame.evaluate(INSTRUMENT)
                # 首屏链路静默后再起测：否则引导期的重绘会被算进这一次点击
                await asyncio.sleep(1.5)
                await frame.evaluate(RESET)

                async def slow_list(route):
                    requested.append(round(time.monotonic(), 3))
                    await asyncio.sleep(delay_ms / 1000)
                    await route.continue_()

                requested.clear()
                before = await frame.evaluate(SNAPSHOT)
                await page.route("**/api/asset-registry/assets?**", slow_list)
                await page.click('[data-asset-tree-entry="mine:root:root_a"]')
                # 【QIN-603 R3】列表在途期间制造一次真实的整页重绘请求：点工具栏里已选中的
                # 「方格视图」按钮（处理器必调 render()，且不改筛选/query）。折叠守卫必须
                # 把它挡住，否则就是「加载态 + 加载态 + 终态」共 3 次 render（AC1 超限）。
                # 用同步 DOM click，不用动态 import，避免模块第二个实例把启动段重跑挂住。
                # 直接观察 .asset-content 是否被替换：MutationObserver 是微任务，只看 renders
                # 计数会被异步性掩盖；守卫在位必须 replaced=false，删掉守卫必 replaced=true。
                trigger = await frame.evaluate(
                    """() => {
                        const btn = document.querySelector('[data-registry-layout="grid"]');
                        if (!btn) return {hasBtn: false, replaced: false};
                        const before = document.querySelector('.asset-content');
                        btn.click();
                        return {hasBtn: true, replaced: before !== document.querySelector('.asset-content')};
                    }"""
                )
                assert trigger["hasBtn"], f"工具栏视图切换按钮不存在：{trigger}"
                assert trigger["replaced"] is False, (
                    f"列表在途期间重复加载态整页重绘未被折叠：{trigger}"
                )
                await asyncio.sleep(min(0.4, delay_ms / 4000))
                mid = await frame.evaluate(
                    """() => { const root = document.getElementById('assetManagerRoot');
                        return {cards: root.querySelectorAll('[data-registry-card]').length,
                                loading: root.innerHTML.includes('正在读取')}; }"""
                )
                # 判据只看「完成前保持加载态、不提前标就绪」：加载态是否保留上一屏网格
                # 由既有实现决定（1500ms 与 5000ms 实测不同），不属于本票要固定的行为。
                assert mid["loading"] is True, f"列表未返回前必须处于加载态：{mid}"
                assert mid["cards"] == 0 or mid["cards"] == before["cards"], (
                    f"列表未返回前不得出现新目录的卡片：{before} -> {mid}"
                )

                state = {"cards": 0, "renders": 0}
                deadline = time.monotonic() + 90
                while time.monotonic() < deadline:
                    await asyncio.sleep(0.2)
                    state = await frame.evaluate(SNAPSHOT)
                    if state["cards"] > 0:
                        break
                assert state["cards"] > 0, "延迟结束后必须落地终态卡片"
                await asyncio.sleep(1.0)
                return await frame.evaluate(SNAPSHOT)
            finally:
                await browser.close()

    try:
        final = asyncio.run(scenario())
    finally:
        stop()
    assert final["renders"] <= MAX_RENDERS, (
        f"慢响应下仍必须 ≤{MAX_RENDERS} 次重绘：{final}；"
        f"assets 请求 {len(requested)} 次：{requested}"
    )
    assert final["cards"] > 0, f"终态必须有卡片：{final}"
