import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PYTHON = String.raw`
import asyncio
import base64
import json
import os
import re
import tempfile
from urllib.parse import urlsplit
from pathlib import Path

work = tempfile.TemporaryDirectory(prefix="qin685-browser-")
root = Path(work.name)
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(root / "data"),
    "GW_LOCAL_AUTH_DB": str(root / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DATA_DIR": str(root / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
    "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
})
os.environ.pop("GW_ALLOWED_ROOTS", None)

from fastapi.testclient import TestClient
from playwright.async_api import async_playwright
from gw.api.app import create_app

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
TEST_ORIGIN = "http://testserver"
segments = [
    {"start_sec": 0.0, "end_sec": 1.0, "tags": ["开场"], "summary": "远景"},
    {"start_sec": 1.0, "end_sec": 3.0, "tags": ["动作"], "summary": "人物转身"},
]
items = [
    {"name": "qin685-two-scenes.webm", "kind": "video", "frame_rate": 25.0, "duration": 3.0, "tags": ["scene"], "metadata": {"frame_rate": 25.0, "duration": 3.0, "video_segments": segments}},
    {"name": "qin685-one-scene.webm", "kind": "video", "frame_rate": 25.0, "duration": 3.0, "metadata": {"frame_rate": 25.0, "duration": 3.0, "video_segments": [segments[0]]}},
    {"name": "qin685-no-scenes.webm", "kind": "video", "frame_rate": 25.0, "duration": 3.0, "metadata": {"frame_rate": 25.0, "duration": 3.0, "video_segments": []}},
    {"name": "qin685-still.png", "kind": "image", "metadata": {}},
]

async def main():
    errors = []
    requests = []
    evidence = []
    async with async_playwright() as playwright:
        browser = await playwright.chromium.launch(channel="chrome", headless=True)
        try:
            context = await browser.new_context(viewport={"width": 724, "height": 960}, service_workers="block")
            page = await context.new_page()
            video_base64 = await page.evaluate("""async () => {
                const canvas=document.createElement('canvas'); canvas.width=320; canvas.height=180;
                const ctx=canvas.getContext('2d'); const stream=canvas.captureStream(25);
                const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8'}); const chunks=[];
                recorder.ondataavailable=event=>{if(event.data.size)chunks.push(event.data)};
                recorder.start(); const until=performance.now()+2600;
                while(performance.now()<until){ctx.fillStyle='hsl('+(Math.floor(performance.now()/12)%360)+' 70% 50%)';ctx.fillRect(0,0,320,180);await new Promise(resolve=>setTimeout(resolve,40));}
                const blob=await new Promise(resolve=>{recorder.onstop=()=>resolve(new Blob(chunks,{type:'video/webm'}));recorder.stop()});
                stream.getTracks().forEach(track=>track.stop());
                const bytes=new Uint8Array(await blob.arrayBuffer());
                let binary=''; for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
                return btoa(binary);
            }""")
            video_bytes = base64.b64decode(video_base64)
            assert len(video_bytes) > 1024, f"synthetic test video too small: {len(video_bytes)} bytes"
            page.on("pageerror", lambda error: errors.append(str(error)))
            with TestClient(create_app()) as client:
                imported = client.post("/api/asset-registry/assets/import", headers=AUTH, json={"items": items})
                assert imported.status_code == 200, imported.text[:500]
                asset_ids = imported.json()["asset_ids"]
                assert len(asset_ids) == 4
                assert client.get("/api/asset-registry/assets", headers=AUTH).status_code == 200

                async def proxy(route):
                    request = route.request
                    parsed = urlsplit(request.url)
                    requests.append((request.method, parsed.path))
                    if request.method == "GET" and re.fullmatch(r"/api/asset-registry/assets/[^/]+/media", parsed.path):
                        range_header = request.headers.get("range", "")
                        match = re.fullmatch(r"bytes=(\d+)-(\d*)", range_header)
                        if match:
                            start = int(match.group(1))
                            end = min(int(match.group(2)) if match.group(2) else len(video_bytes) - 1, len(video_bytes) - 1)
                            body = video_bytes[start:end + 1]
                            await route.fulfill(status=206, headers={"Content-Type":"video/webm", "Accept-Ranges":"bytes", "Content-Range":f"bytes {start}-{end}/{len(video_bytes)}", "Content-Length":str(len(body))}, body=body)
                        else:
                            await route.fulfill(status=200, headers={"Content-Type":"video/webm", "Accept-Ranges":"bytes", "Content-Length":str(len(video_bytes))}, body=video_bytes)
                        return
                    if parsed.path == "/api/asset-auth/status":
                        await route.fulfill(status=200, content_type="application/json", body=json.dumps({
                            "auth_mode": "local", "oidc_ready": False, "authenticated": True,
                            "principal": {"user_id": "qin685-test", "username": "qin685-test", "role": "editor"},
                            "login_available": False, "logout_available": False,
                            "release_authorized": False, "trusted_local": {"enabled": False, "established": False, "mode": "disabled"},
                        }))
                        return
                    headers = {key: value for key, value in request.headers.items()
                               if key.lower() in {"accept", "content-type", "if-none-match", "if-modified-since", "range"}}
                    headers.update(AUTH)
                    headers["Origin"] = TEST_ORIGIN
                    body = request.post_data_buffer
                    response = client.request(request.method, parsed.path + (("?" + parsed.query) if parsed.query else ""), headers=headers, content=body, follow_redirects=False)
                    filtered = {key: value for key, value in response.headers.items()
                                if key.lower() not in {"content-length", "content-encoding", "transfer-encoding", "connection", "date", "server"}}
                    await route.fulfill(status=response.status_code, headers=filtered, body=response.content)

                await context.route("http://testserver/**", proxy)
                await page.goto(TEST_ORIGIN + "/static/asset-manager.html?embedded=1&vault=1", wait_until="domcontentloaded", timeout=60000)
                await page.locator("#assetManagerRoot").wait_for(state="visible", timeout=30000)
                await page.locator(f'[data-registry-card="{asset_ids[0]}"]').wait_for(state="visible", timeout=30000)

                async def select_asset(asset_id, expect_video_detail=True):
                    detail = page.locator(".asset-detail-viewer")
                    if await detail.is_visible():
                        await detail.locator("[data-detail-viewer-close]").click(timeout=10000)
                        await detail.wait_for(state="hidden", timeout=5000)
                    await page.locator(f'[data-registry-card="{asset_id}"]').click(timeout=15000)
                    await page.keyboard.press('Backquote')
                    await page.locator(".asset-detail-viewer").wait_for(state="visible", timeout=15000)
                    if expect_video_detail:
                        await page.locator(".asset-detail-viewer .asset-video-detail").first.wait_for(state="visible", timeout=15000)
                    await page.wait_for_timeout(350)

                async def close_panel(scope, panel):
                    await scope.locator("[data-video-segments-toggle]").click(timeout=10000)
                    await panel.wait_for(state="hidden", timeout=5000)
                    await scope.locator("[data-video-segments-toggle]").wait_for(state="visible", timeout=5000)

                async def open_panel(scope):
                    toggle = scope.locator("[data-video-segments-toggle]")
                    await toggle.scroll_into_view_if_needed(timeout=10000)
                    await page.wait_for_timeout(120)
                    await toggle.click(timeout=10000)
                    panel = scope.locator(".asset-video-segments-panel")
                    await panel.wait_for(state="visible", timeout=5000)
                    await page.wait_for_function("""() => {
                        const button=document.querySelector('.asset-detail-viewer .asset-video-segments-panel.is-open [data-video-description-run]');
                        return button && button.dataset.videoDescriptionConfigured !== 'pending';
                    }""", timeout=15000)
                    return panel

                widths = [724, 900, 1440, 1920]
                for width in widths:
                    for theme in ("dark", "light"):
                        await page.set_viewport_size({"width": width, "height": 960})
                        await page.evaluate("theme => { localStorage.setItem('studio_theme', theme); localStorage.setItem('canvas_theme', theme); localStorage.setItem('theme', theme); }", theme)
                        await page.reload(wait_until="domcontentloaded", timeout=60000)
                        await page.locator(f'[data-registry-card="{asset_ids[0]}"]').wait_for(state="visible", timeout=30000)
                        await select_asset(asset_ids[0])
                        scope = page.locator(".asset-detail-viewer .asset-video-detail").first
                        toggle = scope.locator("[data-video-segments-toggle]")
                        assert "场景切片 (2)" in await scope.inner_text()
                        panel = await open_panel(scope)
                        state = await page.evaluate("""() => [...document.querySelectorAll('.asset-detail-viewer .asset-video-detail')].map(s => ({rect: (()=>{const r=s.getBoundingClientRect();return {x:r.x,width:r.width,height:r.height}})(),toggle:s.querySelector('[data-video-segments-toggle]')?.getAttribute('aria-expanded'),panels:[...s.querySelectorAll('.asset-video-segments-panel')].map(p=>({hidden:p.hidden,open:p.classList.contains('is-open'),rect:(()=>{const r=p.getBoundingClientRect();return {x:r.x,width:r.width,height:r.height}})()}))}))""")
                        assert any(panel.get("open") for scope_state in state for panel in scope_state["panels"]), state
                        metrics = await page.evaluate("""() => {
                            const p=document.querySelector('.asset-detail-viewer .asset-video-detail .asset-video-segments-panel');
                            const s=p?.closest('.asset-video-detail');
                            const r=p?.getBoundingClientRect(), d=s?.getBoundingClientRect();
                            const cs=p&&getComputedStyle(p);
                            const rows=[...(p?.querySelectorAll('.asset-video-segment-row')||[])].map(row=>{
                              const a=row.querySelector('.asset-video-segment-chip')?.getBoundingClientRect();
                              const b=row.querySelector('[data-video-description-cell]');
                              const br=b?.getBoundingClientRect();
                              return {aY:a?.top,bY:br?.top,description:b?.innerText||''};
                            });
                            return {x:r?.x,y:r?.y,width:r?.width,height:r?.height,detailWidth:d?.width,right:r?.right,bottom:r?.bottom,
                              borderWidth:cs?.borderTopWidth,borderRadius:cs?.borderTopLeftRadius,display:cs?.display,
                              header:p?.querySelector('.asset-video-segments-head')?.innerText,theme:document.documentElement.getAttribute('data-theme'),rows};
                        }""")
                        assert metrics["display"] == "flex", metrics
                        assert abs(metrics["width"] - metrics["detailWidth"]) <= 1, metrics
                        assert metrics["x"] >= 7 and metrics["right"] <= width - 7, metrics
                        assert metrics["y"] >= 7 and metrics["bottom"] <= 953, metrics
                        assert metrics["borderWidth"] == "1px" and float(metrics["borderRadius"].replace("px", "")) >= 8, metrics
                        assert len(metrics["rows"]) == 2, metrics
                        assert metrics["theme"] == theme, metrics
                        assert all(abs(row["aY"] - row["bY"]) <= 2 for row in metrics["rows"]), metrics
                        assert all(text in metrics["rows"][index]["description"] for index, text in enumerate(("远景", "人物转身"))), metrics
                        assert all("00:00" not in row["description"] and "00:01" not in row["description"] for row in metrics["rows"]), metrics
                        assert "生成画面描述" in metrics["header"] and "fps" not in metrics["header"].lower()
                        assert await panel.locator("[data-video-description-run]").count() == 1
                        evidence.append({"width": width, "theme": theme, "popover": metrics})
                        await close_panel(scope, panel)

                # AC3：经产品页真实浮窗切片委托跳转到起点并自动播放。
                two = page.locator(".asset-detail-viewer .asset-video-detail").first
                video = page.locator(".asset-detail-viewer video.asset-detail-player").first
                await video.wait_for(state="visible", timeout=10000)
                await page.wait_for_function("""() => {
                    const video=document.querySelector('.asset-detail-viewer video.asset-detail-player');
                    return video && video.readyState >= 1 && Number.isFinite(video.duration) && video.duration > 1.1;
                }""", timeout=20000)
                panel = await open_panel(two)
                await panel.locator(".asset-video-segment-chip").nth(1).click(timeout=10000)
                await page.wait_for_function("""() => {
                    const video=document.querySelector('.asset-detail-viewer video.asset-detail-player');
                    return video && video.currentTime >= 0.95 && video.currentTime < 1.3 && !video.paused;
                }""", timeout=10000)
                assert await panel.get_attribute("hidden") is not None
                assert await two.locator("[data-video-segments-toggle]").get_attribute("aria-expanded") == "false"
                assert await page.locator(".asset-detail-viewer").is_visible()

                # 确认 AC13 的取消路径不触发生成任务；确认路径须导航至既有设置分区。
                two = page.locator(".asset-detail-viewer .asset-video-detail").first
                await open_panel(two)
                action = two.locator("[data-video-description-run]")
                async with page.expect_event("dialog") as dialog_info:
                    click_task = asyncio.create_task(action.click())
                dialog = await dialog_info.value
                assert "设置" in dialog.message, dialog.message
                await dialog.dismiss()
                await click_task
                assert "/static/asset-manager.html" in page.url
                assert not any(method == "POST" and path.startswith("/api/") and ("description" in path or "video-job" in path) for method, path in requests)

                async with page.expect_event("dialog") as dialog_info:
                    click_task = asyncio.create_task(action.click())
                dialog = await dialog_info.value
                assert "设置" in dialog.message, dialog.message
                await dialog.accept()
                await click_task
                await page.wait_for_url("**/static/pages/settings.html?section=smart-search", timeout=15000)
                assert not any(method == "POST" and path.startswith("/api/") and ("description" in path or "video-job" in path) for method, path in requests)

                await page.close()
                page = await context.new_page()
                page.on("pageerror", lambda error: errors.append(str(error)))
                await page.goto(TEST_ORIGIN + "/static/asset-manager.html?embedded=1&vault=1", wait_until="domcontentloaded", timeout=60000)
                await page.locator("#assetManagerRoot").wait_for(state="visible", timeout=30000)
                await select_asset(asset_ids[1])
                one = page.locator(".asset-detail-viewer .asset-video-detail").first
                assert "场景切片 (1)" in await one.inner_text()
                one_panel = await open_panel(one)
                assert await one.locator(".asset-video-segment-row").count() == 1
                await close_panel(one, one_panel)

                await select_asset(asset_ids[2], expect_video_detail=False)
                assert await page.locator(".asset-detail-viewer .asset-video-detail [data-video-segments-toggle]").count() == 0
                await select_asset(asset_ids[3], expect_video_detail=False)
                assert await page.locator(".asset-detail-viewer .asset-video-detail [data-video-segments-toggle]").count() == 0

                assert not errors, errors
                print("QIN685_BROWSER_EVIDENCE=" + json.dumps({"assets": asset_ids, "matrix": evidence, "page_errors": errors}, ensure_ascii=False))
            await context.close()
        finally:
            await browser.close()
    work.cleanup()

asyncio.run(main())
`;

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const BROWSER_PREFLIGHT = spawnSync(PYTHON_COMMAND, ['-c', String.raw`
import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少产品页验收运行时依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((path for path in candidates if os.path.isfile(path)), None)
if not chrome:
    raise SystemExit('未找到系统 Chrome')
`], {cwd: ROOT, encoding: 'utf8'});
const BROWSER_SKIP = BROWSER_PREFLIGHT.status === 0
    ? false
    : `当前运行环境未提供 TestClient/Playwright/系统 Chrome，产品页浏览器验收未执行：${(BROWSER_PREFLIGHT.stderr || BROWSER_PREFLIGHT.stdout || '').trim()}`;

test('QIN-685: TestClient + 系统 Chrome 产品页验收与 AC10–13 四宽双主题布局', {timeout: 180_000, skip: BROWSER_SKIP}, () => {
    const result = spawnSync(PYTHON_COMMAND, ['-c', PYTHON], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 170_000,
        env: {
            ...process.env,
            GW_RUNTIME_MODE: 'test',
            GW_AUTH_MODE: 'local',
            GW_DISABLE_AGENT_INTEGRATION: '1',
            GW_TEST_ALLOW_CSP_UNSAFE_EVAL: '1',
        },
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /QIN685_BROWSER_EVIDENCE=/);
    process.stdout.write(result.stdout);
});
