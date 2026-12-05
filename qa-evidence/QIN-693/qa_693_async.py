"""QIN-693 独立 QA（异步部分）：慢导入与代际隔离。

async Playwright：路由层延迟 1500/5000ms 期间仍可读 DOM（sync API 会阻塞驱动线程），
覆盖 AC7「响应前不得提前成功、不得放上画布」与 AC6「关闭/切换画布后过期结果不写入错误代际」。
TestClient 调用放进线程（asyncio.to_thread），避免阻塞事件循环。
"""

from __future__ import annotations

import asyncio
import io
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

REPO = Path(os.environ.get("GW_QA_REPO") or Path(__file__).resolve().parents[3])
sys.path.insert(0, str(REPO))

from PIL import Image
from playwright.async_api import async_playwright

from fastapi.testclient import TestClient
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
PAGE_URL = "http://testserver/static/pages/assets.html"
SOURCE_ID = "qa693_async_source"
ALT_ID = "qa693_async_alt"
IMPORT_PATH = "/api/asset-registry/assets/import"
SUCCESS_TEXT = "已粘贴并导入当前素材库"


def _png(color=(24, 64, 120)) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (96, 64), color).save(buffer, format="PNG")
    return buffer.getvalue()


def _asset(asset_id: str, source: Path) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    return {
        "id": asset_id, "asset_id": asset_id, "name": source.name, "kind": "image",
        "display_path": str(source), "root_id": root_id, "storage_root_id": root_id,
        "canonical_relpath": canonical, "size_bytes": int(info.st_size),
        "scan_version": {"size_bytes": int(info.st_size), "mtime_ns": int(info.st_mtime_ns),
                          "ino": int(getattr(info, "st_ino", 0) or 0), "dev": int(getattr(info, "st_dev", 0) or 0)},
        "version": 1, "created_at": "2026-12-03T00:00:00Z", "updated_at": "2026-12-03T00:00:00Z",
        "hidden": False, "archived": False, "is_remote": False, "metadata": {"width": 96, "height": 64},
        "tags": [], "relations": [],
    }


SNAP_JS = """() => {
  const frame = document.getElementById('assetVaultFrame');
  const doc = frame && frame.contentDocument;
  const status = document.getElementById('assetVaultStatus');
  const node = status && (status.querySelector('[data-gw-topbar-runner]') || status);
  return {
    statusText: node ? (node.textContent || '').trim() : '',
    objects: doc ? [...doc.querySelectorAll('[data-detail-media-object]')].map(el => ({id: el.getAttribute('data-detail-media-object'),
        selected: el.classList.contains('is-selected')})) : [],
    viewerOpen: Boolean(doc && doc.querySelector('[data-detail-media-canvas-viewport]')),
    currentTitle: doc ? ((doc.querySelector('[data-detail-reference-title]') || {}).textContent || '').trim() : '',
  };
}"""


async def _paste(page, png: bytes) -> None:
    await page.evaluate(
        """payload => {
            const frame = document.getElementById('assetVaultFrame');
            const doc = frame.contentDocument;
            const bytes = Uint8Array.from(payload.bytes);
            const file = new File([bytes], payload.name, {type: 'image/png'});
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            const event = new Event('paste', {bubbles: true, cancelable: true});
            Object.defineProperty(event, 'clipboardData', {value: dataTransfer});
            const viewport = doc.querySelector('[data-detail-media-canvas-viewport]');
            if (viewport && typeof viewport.focus === 'function') viewport.focus({preventScroll: true});
            doc.dispatchEvent(event);
        }""",
        {"bytes": list(png), "name": "慢档样本.png"},
    )


class Checker:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        self.notes: list[str] = []

    def check(self, name: str, ok: bool, detail: Any = None) -> None:
        self.items.append({"check": name, "ok": bool(ok), "detail": detail})

    def failures(self) -> list[dict[str, Any]]:
        return [item for item in self.items if not item["ok"]]


async def main() -> int:
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="qa693-async-"))
    data = tmp / "data"
    roots = tmp / "roots"
    data.mkdir()
    roots.mkdir()
    first = roots / "qa693-async-source.png"
    first.write_bytes(_png((24, 64, 120)))
    second = roots / "qa693-async-alt.png"
    second.write_bytes(_png((120, 64, 24)))
    os.environ.update(
        {
            "GW_RUNTIME_MODE": "test", "GW_AUTH_MODE": "local", "GW_DATA_DIR": str(data),
            "GW_LOCAL_AUTH_DB": str(tmp / "auth" / "auth.sqlite3"), "GW_VIDEO_DATA_DIR": str(tmp / "video"),
            "GW_ALLOWED_ROOTS": str(roots), "GW_DISABLE_AGENT_INTEGRATION": "1", "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
        }
    )
    from gw.projects_hub import service as projects_service_module
    from gw.projects_hub.service import ProjectsService

    projects_service_module.default_projects_service = ProjectsService(seed_golden_fixture=True)
    raw = asset_repo._blank()
    raw["assets"] = {SOURCE_ID: _asset(SOURCE_ID, first), ALT_ID: _asset(ALT_ID, second)}
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None

    control = {"delay_ms": 0, "imports": 0}
    check = Checker()

    pw = await async_playwright().start()
    with TestClient(create_app()) as client:
        browser = await pw.chromium.launch(channel="chrome", headless=True)
        page = await browser.new_page(viewport={"width": 1440, "height": 900})

        async def serve(route):
            parsed = urlsplit(route.request.url)
            if parsed.hostname != "testserver":
                await route.abort()
                return
            body = route.request.post_data_buffer or b""
            if parsed.path == IMPORT_PATH:
                control["imports"] += 1
                if control["delay_ms"]:
                    await asyncio.sleep(control["delay_ms"] / 1000)
            headers = {"authorization": AUTH["Authorization"], "x-user-role": AUTH["X-User-Role"]}
            for name in ("accept", "content-type", "if-none-match", "cookie", "range"):
                value = route.request.headers.get(name)
                if value:
                    headers[name] = value
            request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
            response = await asyncio.to_thread(
                lambda: client.request(route.request.method, request_path, headers=headers, content=body)
            )
            response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
            for name in ("cache-control", "etag", "vary", "location"):
                value = response.headers.get(name)
                if value:
                    response_headers[name] = value
            status = response.status_code
            if status == 206:
                status = 200
                response_headers.pop("content-range", None)
            await route.fulfill(status=status, body=response.content, headers=response_headers)

        await page.route("**/*", serve)
        await page.add_init_script("localStorage.setItem('studio_theme','dark'); localStorage.setItem('canvas_theme','dark'); localStorage.setItem('theme','dark');")
        await page.goto(PAGE_URL, wait_until="domcontentloaded")
        await page.wait_for_function("!window.GWAuthGate || window.GWAuthGate.loaded === true")
        frame = page.frame_locator("#assetVaultFrame")
        await frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=40_000)

        async def open_detail(asset_id: str) -> None:
            close = page.locator("#assetVaultFrame").content_frame.locator("[data-detail-viewer-close]")
            if await close.count():
                await close.first.evaluate("el => el.click()")
                await page.wait_for_timeout(700)
            card = frame.locator(f'[data-registry-card="{asset_id}"]')
            await card.wait_for(state="visible", timeout=30_000)
            await card.click()
            await page.wait_for_timeout(400)
            await card.press("Backquote")
            await frame.locator("[data-detail-media-canvas-viewport]").wait_for(state="visible", timeout=30_000)
            await page.wait_for_timeout(700)

        # ---------- AC7 慢档 1500 / 5000ms ----------
        for delay in (1500, 5000):
            await open_detail(SOURCE_ID)
            before = await page.evaluate(SNAP_JS)
            control["delay_ms"] = delay
            await _paste(page, _png((200, 40, 40)))
            await page.wait_for_timeout(min(800, delay // 2))
            during = await page.evaluate(SNAP_JS)
            check.check(f"AC7.slow_{delay}.in_flight_status",
                        "正在把剪贴板图片导入" in during["statusText"] and SUCCESS_TEXT not in during["statusText"],
                        during["statusText"])
            check.check(f"AC7.slow_{delay}.no_object_before_response",
                        len(during["objects"]) == len(before["objects"]), {"before": len(before["objects"]), "during": len(during["objects"])})
            await page.wait_for_function(
                """expected => { const s = document.getElementById('assetVaultStatus');
                    const n = s && (s.querySelector('[data-gw-topbar-runner]') || s);
                    return n && (n.textContent || '').includes(expected); }""",
                arg=SUCCESS_TEXT,
                timeout=delay + 15_000,
            )
            after = await page.evaluate(SNAP_JS)
            check.check(f"AC7.slow_{delay}.completes",
                        len(after["objects"]) == len(before["objects"]) + 1
                        and sum(1 for item in after["objects"] if item["selected"]) == 1,
                        {"before": len(before["objects"]), "after": len(after["objects"])})
            control["delay_ms"] = 0
            await page.wait_for_timeout(600)

        # ---------- AC6 关闭再进入：过期结果不写入新代际 ----------
        await open_detail(SOURCE_ID)
        before = await page.evaluate(SNAP_JS)
        assets_before = len(asset_repo.state().read()["assets"])
        control["delay_ms"] = 3000
        await _paste(page, _png((40, 200, 40)))
        await page.wait_for_timeout(700)
        close = page.locator("#assetVaultFrame").content_frame.locator("[data-detail-viewer-close]")
        await close.first.evaluate("el => el.click()")
        await page.wait_for_timeout(500)
        reopened = await page.evaluate(SNAP_JS)
        check.check("AC6.close_during_import", reopened["viewerOpen"] is False, reopened["viewerOpen"])
        await open_detail(SOURCE_ID)
        stale_before = await page.evaluate(SNAP_JS)
        await page.wait_for_timeout(4200)
        stale_after = await page.evaluate(SNAP_JS)
        assets_after = len(asset_repo.state().read()["assets"])
        check.check("AC6.stale_not_on_reopened_canvas",
                    len(stale_after["objects"]) == len(stale_before["objects"]),
                    {"before": len(stale_before["objects"]), "after": len(stale_after["objects"]),
                     "title": stale_after["currentTitle"]})
        check.check("AC6.import_still_persisted", assets_after == assets_before + 1,
                    {"before": assets_before, "after": assets_after})

        # ---------- AC6 切到另一张画布：过期结果不写入错误画布 ----------
        control["delay_ms"] = 3000
        await _paste(page, _png((90, 90, 20)))
        await page.wait_for_timeout(700)
        await open_detail(ALT_ID)
        alt_before = await page.evaluate(SNAP_JS)
        await page.wait_for_timeout(4200)
        alt_after = await page.evaluate(SNAP_JS)
        check.check("AC6.switch_canvas_no_stale_write",
                    len(alt_after["objects"]) == len(alt_before["objects"]),
                    {"before": len(alt_before["objects"]), "after": len(alt_after["objects"]),
                     "alt": ALT_ID, "title": alt_after["currentTitle"]})
        check.check("AC6.switch_keeps_alt_asset",
                    any(item["id"] == ALT_ID for item in alt_after["objects"]),
                    [item["id"] for item in alt_after["objects"]])
        control["delay_ms"] = 0

        result = {"checks": check.items, "failures": check.failures(), "imports": control["imports"]}
        (out / "qa-693-async.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print("TOTAL", len(check.items), "FAIL", len(check.failures()))
        for item in check.failures():
            print("FAIL", item["check"], json.dumps(item["detail"], ensure_ascii=False)[:240])
        await browser.close()
    await pw.stop()
    return 0 if not check.failures() else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
