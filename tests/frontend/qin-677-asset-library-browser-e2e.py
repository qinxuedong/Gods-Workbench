"""QIN-677 real Chromium evidence for iframe lifecycle, preview delay and layout.

Run through the registered Node test with ``GW_QIN677_REAL_BROWSER=1``. This
uses the real app, FastAPI registry, Chromium DOM/layout engine and product
``GWAssetSessionLifecycle``; it does not use the StubNode asset harness.
"""

from __future__ import annotations

import asyncio
import json
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import pytest
from playwright.async_api import async_playwright

REPO_ROOT = Path(__file__).resolve().parents[2]
E2E_HELPERS = REPO_ROOT / "tests" / "e2e"
if str(E2E_HELPERS) not in sys.path:
    sys.path.insert(0, str(E2E_HELPERS))

import test_qin603_asset_folder_switch_perf as qin603  # noqa: E402


def _start_browser_server() -> tuple[Any, str, Any]:
    """Start the real app with its production lifespan and data-directory lock."""
    import uvicorn

    from gw.api.app import create_app

    probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    probe.bind(("127.0.0.1", 0))
    port = probe.getsockname()[1]
    probe.close()
    server = uvicorn.Server(
        uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_level="error")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while not server.started and thread.is_alive() and time.monotonic() < deadline:
        time.sleep(0.05)
    assert server.started, "真实应用 lifespan 未完成启动"

    def stop() -> None:
        server.should_exit = True
        thread.join(timeout=30)

    return server, f"http://127.0.0.1:{port}", stop


def _head_sha() -> str:
    result = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True, check=True, timeout=10  # noqa: S607  # 测试调用系统 PATH 中的受控命令行工具
    )
    return result.stdout.strip()


async def _asset_frame(page: Any):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        frame = next((item for item in page.frames if "asset-manager.html" in item.url), None)
        if frame is not None:
            return frame
        await asyncio.sleep(0.1)
    raise AssertionError("未找到真实 asset-manager iframe")


async def _wait_for_roots(page: Any) -> None:
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        count = await page.locator('[data-asset-tree-entry^="mine:root:"]').count()
        if count >= len(qin603.ROOTS):
            return
        await page.evaluate("() => document.getElementById('assetSidebarOverview')?.click()")
        await asyncio.sleep(0.2)
    raise AssertionError("资产库真实侧栏没有出现夹具目录")


async def _set_aspect(frame: Any, aspect: str) -> None:
    current = await frame.locator(".registry-content").get_attribute("class") or ""
    current_aspect = "square" if "registry-aspect-square" in current else "original"
    if current_aspect != aspect:
        await frame.locator("[data-registry-aspect-toggle]").click()
    await frame.wait_for_function(
        "aspect => document.querySelector('.registry-content')?.classList.contains('registry-aspect-' + aspect)",
        arg=aspect,
        timeout=15000,
    )


async def _ensure_grid(frame: Any) -> None:
    current = await frame.locator(".registry-content").get_attribute("class") or ""
    if "registry-layout-grid" not in current:
        await frame.locator('[data-registry-layout="grid"]').click()
    await frame.wait_for_function(
        "() => document.querySelector('.registry-content')?.classList.contains('registry-layout-grid')",
        timeout=15000,
    )


async def _layout_snapshot(frame: Any) -> dict[str, Any]:
    return await frame.evaluate(
        r"""() => {
            const scroll = document.querySelector('.registry-assets-scroll');
            const grid = scroll?.querySelector('.registry-grid');
            if (!scroll || !grid) return {error:'missing scroll or registry grid'};
            const sr = scroll.getBoundingClientRect();
            const clip = {left:Math.max(0,sr.left),right:Math.min(innerWidth,sr.right),top:Math.max(0,sr.top),bottom:Math.min(innerHeight,sr.bottom)};
            const gr = grid.getBoundingClientRect();
            const gs = getComputedStyle(grid);
            const gap = Number.parseFloat(gs.getPropertyValue('--registry-masonry-gap'))
                || Number.parseFloat(gs.columnGap) || 10;
            const cards = [...grid.querySelectorAll('.registry-card')].map(node => {
                const r = node.getBoundingClientRect();
                return {id:node.dataset.registryCard, left:r.left, right:r.right, top:r.top, bottom:r.bottom,
                    width:r.width, height:r.height, selected:node.classList.contains('selected')};
            });
            const visible = cards.filter(c => c.width > 0 && c.height > 0 && c.right > clip.left + 0.5
                && c.left < clip.right - 0.5 && c.bottom > clip.top + 0.5 && c.top < clip.bottom - 0.5);
            const xs = [...new Set(visible.map(c => Math.round(c.left * 10) / 10))].sort((a,b) => a-b);
            const rowTop = Math.min(...visible.map(c => c.top));
            const firstRow = visible.filter(c => Math.abs(c.top - rowTop) < 2).sort((a,b) => a.left-b.left);
            const horizontalGaps = firstRow.slice(1).map((c,i) => c.left - firstRow[i].right);
            const byColumn = new Map();
            visible.forEach(c => {
                const x = Math.round(c.left * 10) / 10;
                if (!byColumn.has(x)) byColumn.set(x, []);
                byColumn.get(x).push(c);
            });
            const verticalGaps = [];
            for (const column of byColumn.values()) {
                column.sort((a,b) => a.top-b.top);
                for (let i=1; i<column.length; i++) verticalGaps.push(column[i].top-column[i-1].bottom);
            }
            let overlaps = 0;
            for (let i=0; i<visible.length; i++) for (let j=i+1; j<visible.length; j++) {
                const a=visible[i], b=visible[j];
                if (Math.min(a.right,b.right)-Math.max(a.left,b.left) > 1
                    && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top) > 1) overlaps++;
            }
            const clipped = visible.filter(c => c.left < clip.left-1 || c.right > clip.right+1).length;
            const columns = gs.display === 'grid' ? gs.gridTemplateColumns.trim().split(/\s+/).length : xs.length;
            const color = getComputedStyle(document.documentElement).color;
            const background = getComputedStyle(document.body).backgroundColor;
            return {theme:document.documentElement.dataset.theme, width:innerWidth, hostWidth:window.parent.innerWidth, height:innerHeight,
                aspect:document.querySelector('.registry-content')?.className.includes('registry-aspect-square')?'square':'original',
                layout:document.querySelector('.registry-content')?.className.includes('registry-layout-grid')?'grid':'other',
                scroll:{left:sr.left,right:sr.right,top:sr.top,bottom:sr.bottom,width:sr.width,height:sr.height},
                grid:{left:gr.left,right:gr.right,width:gr.width,display:gs.display,gap,template:gs.gridTemplateColumns},
                visible:visible.length,total:cards.length,columns,occupiedColumns:xs.length,firstRow:firstRow.length,
                horizontalGaps,verticalGaps,overlaps,clipped,zeroSized:visible.filter(c=>c.width<=0||c.height<=0).length,
                selectedVisible:visible.filter(c=>c.selected).length,color,background};
        }"""
    )


async def _wait_registry_idle(frame: Any, max_wait_sec: float = 40) -> None:
    deadline = time.monotonic() + max_wait_sec
    while time.monotonic() < deadline:
        state = await frame.evaluate(
            """() => {
                const sc=document.querySelector('.registry-assets-scroll');
                const cards=[...(sc?.querySelectorAll('.registry-card')||[])];
                const r=sc?.getBoundingClientRect();
                const clip={left:Math.max(0,r.left),right:Math.min(innerWidth,r.right),top:Math.max(0,r.top),bottom:Math.min(innerHeight,r.bottom)};
                const visible=cards.filter(card=>{const b=card.getBoundingClientRect();return b.width>0&&b.height>0&&b.right>clip.left&&b.left<clip.right&&b.bottom>clip.top&&b.top<clip.bottom;});
                const loaded=visible.filter(card=>[...card.querySelectorAll('img[data-registry-preview-loaded="true"]')].some(img=>img.complete&&img.naturalWidth>0));
                return {cards:cards.length,visible:visible.length,loaded:loaded.length};
            }"""
        )
        if state.get("cards", 0) and state.get("visible", 0) >= 2 and state.get("loaded", 0) >= 2:
            return
        await asyncio.sleep(0.1)
    raise AssertionError(f"真实视口未得到至少两张已解码缩略图：{state}")


@pytest.mark.parametrize(("delay_ms", "aspect"), [(1500, "original"), (5000, "original"), (1500, "square"), (5000, "square")])
def test_qin677_real_iframe_reentry_keeps_decoded_thumbnails_during_preview_delay(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, delay_ms: int, aspect: str
) -> None:
    """Real shell navigation, product iframe lifecycle and a delayed product preview request."""

    old_count = qin603.PER_FOLDER
    qin603.PER_FOLDER = 120
    try:
        qin603._seed_workspace(tmp_path, monkeypatch)
    finally:
        qin603.PER_FOLDER = old_count
    server, base, stop = _start_browser_server()
    errors: list[str] = []
    evidence: dict[str, Any] = {"head": _head_sha(), "delay_ms": delay_ms, "aspect": aspect}

    async def scenario() -> None:
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(channel="chrome", headless=True)
            try:
                context = await browser.new_context(viewport={"width": 724, "height": 900})
                login = await context.request.post(
                    base + "/api/asset-auth/local/login",
                    data={"username": "qin677_e2e", "password": "Test2026"},
                    headers={"Origin": base},
                )
                if login.status != 200:
                    setup = await context.request.post(
                        base + "/api/asset-auth/local/setup",
                        data={"username": "qin677_e2e", "password": "Test2026"},
                        headers={"Origin": base},
                    )
                    assert setup.status in (201, 409), (setup.status, (await setup.text())[:300])
                page = await context.new_page()
                page.on("pageerror", lambda error: errors.append(str(error)))
                await page.goto(base + "/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000)
                await _wait_for_roots(page)
                async with page.expect_response(
                    lambda response: urlparse(response.url).path == "/api/asset-registry/assets"
                    and parse_qs(urlparse(response.url).query).get("root_id") == ["root_a"],
                    timeout=60000,
                ) as root_response_info:
                    await page.locator('[data-asset-tree-entry="mine:root:root_a"]').click()
                root_response = await root_response_info.value
                assert root_response.ok, (root_response.status, root_response.url)
                frame = await _asset_frame(page)
                await frame.wait_for_selector(".registry-content", timeout=60000)
                await frame.wait_for_load_state("networkidle", timeout=60000)
                await asyncio.sleep(0.6)
                await _ensure_grid(frame)
                await _set_aspect(frame, aspect)
                await frame.wait_for_function("() => document.querySelectorAll('[data-registry-card]').length >= 36", timeout=60000)

                await frame.evaluate("""() => {
                    window.scrollTo(0, 180);
                }""")
                await _wait_registry_idle(frame)
                warm = await frame.evaluate(
                    """() => {
                        const sc=document.querySelector('.registry-assets-scroll'), r=sc.getBoundingClientRect();
                        const clip={left:Math.max(0,r.left),right:Math.min(innerWidth,r.right),top:Math.max(0,r.top),bottom:Math.min(innerHeight,r.bottom)};
                        const records=[...sc.querySelectorAll('.registry-card')].flatMap(card=>[...card.querySelectorAll('img[data-registry-preview-loaded="true"]')].map(img=>{
                            const b=img.getBoundingClientRect();
                            return {id:card.dataset.registryCard,img,src:img.currentSrc||img.src,checked:card.querySelector('[data-registry-check]')?.checked,
                                visible:b.width>0&&b.height>0&&b.right>clip.left&&b.left<clip.right&&b.bottom>clip.top&&b.top<clip.bottom};
                        })).filter(item=>item.visible&&item.img.complete&&item.img.naturalWidth>0);
                        if(!records.length) return {error:'no decoded visible preview'};
                        const chosen=records.filter(item=>!String(item.id).startsWith('structure:')).slice(0,Math.min(2,records.length));
                        if(!chosen.length) return {error:'no decoded ordinary asset preview'};
                        const coldTarget=records.find(item=>!chosen.some(selected=>selected.id===item.id));
                        chosen.forEach(item=>{const card=document.querySelector(`[data-registry-card="${CSS.escape(item.id)}"]`);card.querySelector('[data-registry-check]')?.click();});
                        const selected=chosen[0];
                        const scroller= document.querySelector('.registry-assets-scroll');
                        const current=chosen.map(item=>{
                            const card=document.querySelector(`[data-registry-card="${CSS.escape(item.id)}"]`);
                            const img=card?.querySelector('img[data-registry-preview-loaded="true"]');
                            return {id:item.id,img,src:img?.currentSrc||img?.src||''};
                        });
                        window.__qin677Warm={scrollNode:scroller,scrollTop:document.scrollingElement.scrollTop,records:current,selectedId:selected.id,
                            targetId:coldTarget?.id||'',targetSource:coldTarget?.src||'',
                            frameToken:window.__qin677FrameToken||(window.__qin677FrameToken=crypto.randomUUID())};
                        return {ids:chosen.map(item=>item.id),scrollTop:document.scrollingElement.scrollTop,selectedId:selected.id,
                            targetId:coldTarget?.id||'',targetSource:coldTarget?.src||'',
                            selectedBefore:{class:document.querySelector(`[data-registry-card="${CSS.escape(selected.id)}"]`)?.classList.contains('selected'),
                                checked:document.querySelector(`[data-registry-card="${CSS.escape(selected.id)}"] [data-registry-check]`)?.checked,
                                ids:[...(window.registrySelectedIds||[])]},
                            total:document.querySelectorAll('[data-registry-card]').length};
                    }"""
                )
                assert "error" not in warm, warm
                assert warm["scrollTop"] > 0, f"需从真实非零列表滚动位置离开：{warm}"
                assert warm["selectedBefore"]["checked"] and warm["selectedBefore"]["class"], warm
                assert warm["targetId"], "必须找到第二张已解码预览，供离开再进入路径注入延迟"
                assert "/api/media-preview" in warm["targetSource"], warm
                evidence["warm_ids"] = warm["ids"]
                evidence["target_id"] = warm["targetId"]
                evidence["saved_scroll_top"] = warm["scrollTop"]

                frame_token = await frame.evaluate("window.__qin677Warm.frameToken")
                iframe = page.locator("#assetVaultFrame")
                assert await iframe.count() == 1

                await page.locator('a.nav-pill-btn[href="projects.html"]').click()
                await page.wait_for_url("**/projects.html", timeout=30000)
                assert await iframe.evaluate("el => el.isConnected && el.closest('.asset-shell-workspace')?.hidden")
                evidence["selection_after_leave"] = await frame.evaluate("[...(window.registrySelectedIds||[])]")

                target_id = warm["targetId"]
                target_setup = await frame.evaluate(
                    """id => {
                        const card=document.querySelector(`[data-registry-card="${CSS.escape(id)}"]`);
                        const image=card?.querySelector('img[data-registry-preview-loaded="true"]');
                        if(!image||!image.complete||!image.naturalWidth) throw new Error('target preview is not decoded');
                        const original=image.currentSrc||image.src;
                        if(!original.includes('/api/media-preview')) throw new Error('target is not a registry preview');
                        const url=new URL(original); url.searchParams.set('w','257');
                        const source=url.href;
                        image.removeAttribute('src');
                        image.removeAttribute('data-registry-preview-loaded');
                        image.dataset.registryPreviewQueued='false';
                        image.dataset.registryPreviewSrc=source;
                        return {source,original,connected:image.isConnected};
                    }""",
                    target_id,
                )
                assert target_setup["source"] != target_setup["original"] and target_setup["source"] != warm["targetSource"] and target_setup["connected"], target_setup
                evidence["evicted_target"] = target_setup
                state: dict[str, Any] = {"target_id": target_id, "armed": True, "elapsed_ms": None}
                started = asyncio.Event()
                completed = asyncio.Event()

                async def delay_target_preview(route: Any) -> None:
                    parsed = parse_qs(urlparse(route.request.url).query)
                    if state["armed"] and parsed.get("asset_id", [""])[0] == state["target_id"]:
                        state["armed"] = False
                        state["request_url"] = route.request.url
                        start = time.monotonic()
                        started.set()
                        await asyncio.sleep(delay_ms / 1000)
                        state["elapsed_ms"] = (time.monotonic() - start) * 1000
                        try:
                            await route.continue_()
                        finally:
                            completed.set()
                    else:
                        await route.continue_()

                async def transient_auth_once(route: Any) -> None:
                    if state.get("auth_fail_once", False):
                        state["auth_fail_once"] = False
                        await route.fulfill(status=503, content_type="application/json", body='{"detail":"temporary"}')
                    else:
                        await route.continue_()

                await page.route("**/api/media-preview**", delay_target_preview)
                state["auth_fail_once"] = True
                await page.route("**/api/asset-auth/status", transient_auth_once)
                await page.locator('a.nav-pill-btn[href="assets.html"]').click()
                await page.wait_for_url("**/assets.html", timeout=30000)
                await page.locator('[data-gw-asset-session-pending="true"]').wait_for(state="visible", timeout=20000)
                evidence["selection_after_unavailable_probe"] = await frame.evaluate("[...(window.registrySelectedIds||[])]")
                assert await iframe.count() == 1 and await iframe.evaluate("el => el.isConnected && el.closest('.asset-shell-workspace')?.hidden"), (
                    "校验暂不可达必须保留原隐藏 iframe，而不是清缓存或新建第二帧"
                )
                assert await frame.evaluate("token => window.__qin677Warm.frameToken===token", frame_token)
                warm_status = await frame.evaluate(
                    """() => window.__qin677Warm.records.map(item=>({id:item.id,connected:item.img.isConnected,
                        complete:item.img.complete,naturalWidth:item.img.naturalWidth,loaded:item.img.dataset.registryPreviewLoaded,
                        src:item.img.currentSrc||item.img.src}))"""
                )
                assert all(row["complete"] and row["naturalWidth"] > 0 for row in warm_status), warm_status

                await page.locator('[data-gw-asset-session-retry="true"]').click()
                await page.wait_for_url("**/assets.html", timeout=30000)
                await page.locator('[data-gw-asset-session-pending="true"]').wait_for(state="detached", timeout=30000)
                await page.wait_for_function(
                    """() => {const f=document.querySelector('#assetVaultFrame');return !!f&&!f.closest('.asset-shell-workspace')?.hidden;}""",
                    timeout=30000,
                )
                assert await iframe.evaluate("el => el.isConnected && !el.closest('.asset-shell-workspace')?.hidden"), "重试后必须恢复同一 iframe"
                restored = await frame.evaluate(
                    """() => {
                        const warm=window.__qin677Warm, sc=document.querySelector('.registry-assets-scroll');
                        const sr=sc.getBoundingClientRect();
                        const records=warm.records.map(item=>{
                            const card=document.querySelector(`[data-registry-card="${CSS.escape(item.id)}"]`);
                            const image=card?.querySelector('img[data-registry-preview-loaded="true"]');
                            const b=card?.getBoundingClientRect();
                            return {id:item.id,sameNode:image===item.img,connected:item.img.isConnected,loaded:item.img.complete&&item.img.naturalWidth>0,
                                sameSource:(item.img.currentSrc||item.img.src)===item.src,
                                visible:!!b&&b.width>0&&b.height>0&&b.right>sr.left&&b.left<sr.right&&b.bottom>sr.top&&b.top<sr.bottom};
                        });
                        const selected=document.querySelector(`[data-registry-card="${CSS.escape(warm.selectedId)}"]`);
                            return {token:window.__qin677FrameToken,scrollSame:sc===warm.scrollNode,scrollTop:document.scrollingElement.scrollTop,
                            expectedScrollTop:warm.scrollTop,records,selected:selected?.classList.contains('selected')&&selected.querySelector('[data-registry-check]')?.checked,
                            selectedId:warm.selectedId,selectedIds:[...(window.registrySelectedIds||[])],
                            documentHeight:document.scrollingElement.scrollHeight,viewportHeight:innerHeight,
                            gridHeight:sc.querySelector('.registry-grid')?.getBoundingClientRect().height,
                            cards:sc.querySelectorAll('[data-registry-card]').length,
                            topSpacer:sc.querySelector('[data-registry-virtual-spacer="top"]')?.style.height,
                            bottomSpacer:sc.querySelector('[data-registry-virtual-spacer="bottom"]')?.style.height,
                            target:document.querySelector(`[data-registry-card="${CSS.escape(window.__qin677TargetId||'')}" ]`)};
                    }"""
                )
                assert restored["token"] == frame_token, "同一 iframe 文档必须复用"
                assert restored["scrollSame"], "离开再进入应继续使用原滚动容器与存活视图"
                assert restored["scrollTop"] == restored["expectedScrollTop"] and restored["scrollTop"] > 0, restored
                assert restored["selected"], {
                    "warm_selected":warm["selectedBefore"],
                    "restored_selected":restored["selected"],
                    "selected_id":restored["selectedId"],
                    "selected_ids":restored["selectedIds"],
                    "selection_after_leave":evidence.get("selection_after_leave"),
                    "selection_after_unavailable_probe":evidence.get("selection_after_unavailable_probe"),
                }
                assert all(row["sameNode"] and row["connected"] and row["loaded"] and row["sameSource"] and row["visible"] for row in restored["records"]), restored
                evidence["restored_selection"] = restored["selectedIds"]
                evidence["restored_warm"] = restored["records"]

                await frame.evaluate(
                    """id => {window.__qin677TargetId=id; const card=document.querySelector(`[data-registry-card="${CSS.escape(id)}"]`); if(!card) throw new Error('new asset card missing'); card.scrollIntoView({block:'nearest'});} """,
                    target_id,
                )
                await asyncio.wait_for(started.wait(), timeout=30)
                during = await frame.evaluate(
                    """() => {
                        const warm=window.__qin677Warm, sc=document.querySelector('.registry-assets-scroll'), sr=sc.getBoundingClientRect();
                        const clip={left:Math.max(0,sr.left),right:Math.min(innerWidth,sr.right),top:Math.max(0,sr.top),bottom:Math.min(innerHeight,sr.bottom)};
                        const records=warm.records.map(item=>{const card=document.querySelector(`[data-registry-card="${CSS.escape(item.id)}"]`);const b=card?.getBoundingClientRect();return {
                            id:item.id,same:card?.querySelector('img[data-registry-preview-loaded="true"]')===item.img,
                            loaded:item.img.complete&&item.img.naturalWidth>0,visible:!!b&&b.width>0&&b.height>0&&b.right>clip.left&&b.left<clip.right&&b.bottom>clip.top&&b.top<clip.bottom};});
                        const target=document.querySelector(`[data-registry-card="${CSS.escape(window.__qin677TargetId)}"]`);
                        const image=target?.querySelector('img');
                        return {records,target:{queued:image?.dataset.registryPreviewLoaded==='true',complete:image?.complete,
                            naturalWidth:image?.naturalWidth,src:image?.currentSrc||image?.src||'',pendingSrc:image?.dataset.registryPreviewSrc||''}};
                    }"""
                )
                assert state["target_id"] in state["request_url"] and "/api/media-preview" in state["request_url"], state
                assert state["elapsed_ms"] is None, "浏览器预览响应必须仍处在人工延迟窗口内"
                assert all(row["same"] and row["loaded"] for row in during["records"]), during
                assert any(row["visible"] for row in during["records"]), "真实等待期间至少一张原有缩略图仍须留在视口"
                assert "/api/media-preview" in during["target"]["src"] and state["target_id"] in during["target"]["src"], during
                assert not (during["target"]["complete"] and during["target"]["naturalWidth"] > 0), (
                    "实际预览请求仍被延迟时，新图片不能已经解码完成", during
                )
                await asyncio.wait_for(completed.wait(), timeout=delay_ms / 1000 + 30)
                assert state["elapsed_ms"] >= delay_ms * 0.95, state
                await frame.wait_for_function(
                    """id => {const card=document.querySelector(`[data-registry-card="${CSS.escape(id)}"]`);return card?.querySelector('img[data-registry-preview-loaded="true"]')?.naturalWidth>0;}""",
                    arg=target_id,
                    timeout=30000,
                )
                evidence["preview_request"] = {"asset_id":target_id,"delay_ms":delay_ms,"actual_delay_ms":round(state["elapsed_ms"],1),"url":state["request_url"]}
                await page.unroute("**/api/asset-auth/status", transient_auth_once)
                await page.unroute("**/api/media-preview**", delay_target_preview)
                assert errors == [], errors
                await context.close()
            finally:
                await browser.close()

    try:
        asyncio.run(scenario())
    finally:
        stop()
    print("QIN677_REAL_REENTRY=" + json.dumps(evidence, ensure_ascii=False, sort_keys=True))


def test_qin677_real_chromium_layout_matrix_724_900_1440_1920_dark_light(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Read real Chromium layout boxes and computed styles for both preview ratios."""

    old_count = qin603.PER_FOLDER
    qin603.PER_FOLDER = 120
    try:
        qin603._seed_workspace(tmp_path, monkeypatch)
    finally:
        qin603.PER_FOLDER = old_count
    server, base, stop = _start_browser_server()
    report: dict[str, Any] = {"head": _head_sha(), "cases": []}

    async def scenario() -> None:
        async with async_playwright() as playwright:
            browser = await playwright.chromium.launch(channel="chrome", headless=True)
            try:
                context = await browser.new_context(viewport={"width": 1440, "height": 900})
                login = await context.request.post(
                    base + "/api/asset-auth/local/login",
                    data={"username": "qin677_layout", "password": "Test2026"},
                    headers={"Origin": base},
                )
                if login.status != 200:
                    setup = await context.request.post(
                        base + "/api/asset-auth/local/setup",
                        data={"username": "qin677_layout", "password": "Test2026"},
                        headers={"Origin": base},
                    )
                    assert setup.status in (201, 409), (setup.status, (await setup.text())[:300])
                page = await context.new_page()
                await page.goto(base + "/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000)
                await _wait_for_roots(page)
                async with page.expect_response(
                    lambda response: urlparse(response.url).path == "/api/asset-registry/assets"
                    and parse_qs(urlparse(response.url).query).get("root_id") == ["root_a"],
                    timeout=60000,
                ) as root_response_info:
                    await page.locator('[data-asset-tree-entry="mine:root:root_a"]').click()
                root_response = await root_response_info.value
                assert root_response.ok, (root_response.status, root_response.url)
                frame = await _asset_frame(page)
                await frame.wait_for_selector(".registry-content", timeout=60000)
                await frame.wait_for_load_state("networkidle", timeout=60000)
                await asyncio.sleep(0.6)
                await _ensure_grid(frame)
                await frame.wait_for_function("() => document.querySelectorAll('[data-registry-card]').length >= 36", timeout=60000)
                selected_id = await frame.locator("[data-registry-card]").first.get_attribute("data-registry-card")
                await frame.locator(f'[data-registry-check="{selected_id}"]').click(force=True)
                for width in (724, 900, 1440, 1920):
                    await page.set_viewport_size({"width":width,"height":900})
                    await frame.wait_for_function("() => document.querySelector('.registry-assets-scroll')?.getBoundingClientRect().width > 0", timeout=15000)
                    for theme in ("dark", "light"):
                        await frame.evaluate("theme => window.StudioTheme.set(theme)", theme)
                        await frame.wait_for_function("theme => document.documentElement.dataset.theme === theme", arg=theme, timeout=10000)
                        for aspect in ("original", "square"):
                            await _set_aspect(frame, aspect)
                            await _ensure_grid(frame)
                            await frame.evaluate("() => {const s=document.querySelector('.registry-assets-scroll'); if(s) s.scrollTop=0;}")
                            await asyncio.sleep(0.2)
                            snapshot = await _layout_snapshot(frame)
                            assert "error" not in snapshot, snapshot
                            assert snapshot["theme"] == theme and snapshot["layout"] == "grid" and snapshot["aspect"] == aspect, snapshot
                            assert snapshot["width"] > 0 and snapshot["scroll"]["width"] > 0 and snapshot["grid"]["width"] > 0, snapshot
                            assert snapshot["visible"] >= 2 and snapshot["zeroSized"] == 0, snapshot
                            assert snapshot["overlaps"] == 0 and snapshot["clipped"] == 0, snapshot
                            assert snapshot["selectedVisible"] >= 1, snapshot
                            assert snapshot["color"] and snapshot["background"] not in ("", "rgba(0, 0, 0, 0)"), snapshot
                            assert snapshot["occupiedColumns"] >= 2, snapshot
                            for gap in snapshot["horizontalGaps"]:
                                assert 5 <= gap <= 14, ("水平列间距异常", snapshot)
                            for gap in snapshot["verticalGaps"]:
                                assert 5 <= gap <= 16, ("垂直卡片间距异常", snapshot)
                            report["cases"].append(snapshot)
                assert len(report["cases"]) == 16
                assert {case["hostWidth"] for case in report["cases"]} == {724,900,1440,1920}
                assert {case["theme"] for case in report["cases"]} == {"dark","light"}
                assert {case["aspect"] for case in report["cases"]} == {"original","square"}
                await context.close()
            finally:
                await browser.close()

    try:
        asyncio.run(scenario())
    finally:
        stop()
    print("QIN677_REAL_LAYOUT=" + json.dumps(report, ensure_ascii=False, sort_keys=True))
