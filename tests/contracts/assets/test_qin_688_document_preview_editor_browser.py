"""QIN-688：以真实 Chrome、产品静态入口和 TestClient API 验收正文控制台。"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import open_playwright

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage

BASE_URL = "http://localhost"
PAGE_URL = f"{BASE_URL}/static/asset-manager.html?embedded=1"
AUTH = {
    "Authorization": "Bearer cleanroom-test",
    "X-User-Role": "editor",
    "Origin": BASE_URL,
}
DOCUMENT = (
    "alpha alpha\nselected fragment\nitalic fragment\nChapter title\n"
    "Subsection title\nList entry\n"
    + "\n".join(f"Line {index:02d} — MIDNIGHT telemetry" for index in range(7, 91))
)


@pytest.fixture(scope="module")
def chrome_browser():
    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as playwright:
        try:
            browser = playwright.chromium.launch(channel="chrome", headless=True)
        except browser_api.Error as exc:
            pytest.skip(f"系统 Chrome 无法启动，未取得真实浏览器证据：{exc}")
        try:
            yield browser
        finally:
            browser.close()


def _seed_asset(asset_id: str, path: Path, kind: str = "document") -> dict[str, Any]:
    root_id, canonical = storage.location_identity(path)
    info = path.stat()
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": path.name,
        "kind": kind,
        "display_path": str(path),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "relative_path": canonical,
        "size_bytes": int(info.st_size),
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 1,
        "created_at": "2026-12-07T00:00:00Z",
        "updated_at": "2026-12-07T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }


def _runtime(
    tmp_path: Path, monkeypatch: Any, *, include_states: bool = True
) -> dict[str, Any]:
    data = tmp_path / "data"
    allowed = tmp_path / "allowed"
    data.mkdir()
    allowed.mkdir()
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(allowed))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_TEST_ALLOW_CSP_UNSAFE_EVAL", "1")

    storage._ALLOWED_ROOTS_STATE_CACHE = None
    storage._ALLOWED_ROOTS_STATE_PATH_CACHE = None
    index_jobs = pytest.importorskip("gw.asset_registry.index_jobs")
    index_jobs.invalidate_root_facets_cache()

    text_path = allowed / "script.txt"
    text_path.write_text(DOCUMENT, encoding="utf-8-sig")
    assets = {"qin688_text": _seed_asset("qin688_text", text_path)}
    if include_states:
        large_path = allowed / "large.txt"
        large_path.write_bytes(b"large document line\n" * 250_000)
        missing_path = allowed / "missing.txt"
        missing_path.write_text("will be removed after registration", encoding="utf-8")
        pdf_path = allowed / "preview.pdf"
        from gw.core.text_pdf import build_text_pdf

        pdf_path.write_bytes(build_text_pdf("QIN-688 原生 PDF 预览"))
        assets.update({
            "qin688_large": _seed_asset("qin688_large", large_path),
            "qin688_missing": _seed_asset("qin688_missing", missing_path),
            "qin688_pdf": _seed_asset("qin688_pdf", pdf_path),
        })
        assets["qin688_remote"] = {
            "id": "qin688_remote",
            "asset_id": "qin688_remote",
            "name": "remote.txt",
            "kind": "document",
            "public_url": "https://example.invalid/remote.txt",
            "size_bytes": 24,
            "version": 1,
            "created_at": "2026-12-07T00:00:00Z",
            "updated_at": "2026-12-07T00:00:00Z",
            "hidden": False,
            "archived": False,
            "is_remote": True,
            "metadata": {},
            "tags": [],
            "relations": [],
        }
    raw = asset_repo._blank()
    raw["assets"] = assets
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    if include_states:
        missing_path.unlink()
    return {"assets": assets, "text_path": text_path, "allowed": allowed}


def _serve_product(client: TestClient, route: Any) -> None:
    request = route.request
    parsed = urlsplit(request.url)
    if parsed.hostname not in {"localhost", "testserver"}:
        route.abort()
        return
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        request.method,
        request_path,
        headers={**request.all_headers(), **AUTH},
        content=request.post_data,
    )
    headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("cache-control", "etag", "vary", "location", "content-security-policy"):
        value = response.headers.get(name)
        if value:
            headers[name] = value
    route.fulfill(status=response.status_code, body=response.content, headers=headers)


def _open_page(
    client: TestClient,
    browser: Any,
    viewport: tuple[int, int],
    asset_ids: list[str],
):
    context = browser.new_context(viewport={"width": viewport[0], "height": viewport[1]})
    context.grant_permissions(
        ["clipboard-read", "clipboard-write"], origin=BASE_URL
    )
    page = context.new_page()
    page.route("**/*", lambda route: _serve_product(client, route))
    page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=120000)
    page.locator("#assetManagerRoot").wait_for(state="attached", timeout=60000)
    page.locator('[data-registry-stat="document"]').click()
    page.wait_for_function(
        "ids => ids.every(id => document.querySelector(`[data-registry-card=\"${id}\"]`))",
        arg=asset_ids,
        timeout=60000,
    )
    page.evaluate(
        "() => document.querySelectorAll('.asset-review-layer.auth-open').forEach(node => node.remove())"
    )
    return context, page


def _open_detail(page: Any, asset_id: str, *, theme: str = "dark") -> None:
    page.evaluate("theme => { document.documentElement.dataset.theme = theme; }", theme)
    page.locator(f'[data-registry-card="{asset_id}"]').click()
    page.keyboard.press("Backquote")
    page.locator(".asset-detail-viewer").wait_for(state="visible", timeout=30000)


@pytest.mark.parametrize("width", [724, 900, 1440, 1920])
@pytest.mark.parametrize("theme", ["dark", "light"])
def test_qin688_document_console_eight_cell_geometry(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any, width: int, theme: str
) -> None:
    """四种宽度×双主题都经过真实资产卡片与正文详情入口。"""
    _runtime(tmp_path, monkeypatch, include_states=False)
    with TestClient(create_app()) as client:
        context, page = _open_page(client, chrome_browser, (width, 900), ["qin688_text"])
        try:
            _open_detail(page, "qin688_text", theme=theme)
            page.locator("[data-detail-text-viewer]").wait_for(state="visible", timeout=30000)
            page.wait_for_function(
                "() => document.querySelector('[data-detail-text-viewer]')?.value.split('\\n').length === 90"
            )
            state = page.evaluate(
                """() => {
                  const selectors = [
                    '.asset-detail-text-console-page', '.asset-detail-console-topbar',
                    '.asset-detail-console-editor-shell', '[data-detail-text-grid]',
                    '[data-detail-text-gutter]', '.asset-detail-console-find-row',
                    '.asset-detail-console-status-cards', '.asset-detail-console-footer'
                  ];
                  const nodes = selectors.map(selector => document.querySelector(selector));
                  const console = nodes[0];
                  const critical = nodes.map((node, index) => ({
                    selector: selectors[index],
                    width: node?.getBoundingClientRect().width || 0,
                    clientWidth: node?.clientWidth || 0,
                    scrollWidth: node?.scrollWidth || 0,
                    overflow: node ? node.scrollWidth - node.clientWidth : 999
                  }));
                  return {
                    theme: document.documentElement.dataset.theme,
                    viewport: window.innerWidth,
                    console: console && {width: console.getBoundingClientRect().width,
                      height: console.getBoundingClientRect().height},
                    critical,
                    documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
                    cards: [...document.querySelectorAll('.asset-detail-console-status-card')]
                      .map(node => node.getBoundingClientRect().width),
                    lineCount: document.querySelector('[data-detail-text-gutter]')?.textContent
                      .trim().split('\\n').length || 0
                  };
                }"""
            )
            assert state["theme"] == theme, state
            assert state["console"]["width"] > 0 and state["console"]["height"] > 0, state
            assert state["documentOverflow"] <= 1, state
            assert all(node["width"] > 0 and node["overflow"] <= 1 for node in state["critical"]), state
            assert len(state["cards"]) == 3 and all(width > 0 for width in state["cards"]), state

            line_alignment = page.evaluate(
                """() => {
                  const grid = document.querySelector('[data-detail-text-grid]');
                  const textarea = grid.querySelector('[data-detail-text-viewer]');
                  const gutter = grid.querySelector('[data-detail-text-gutter]');
                  const lineHeight = Number(grid.dataset.detailTextLineHeight || 24);
                  const zoom = Number.parseFloat(getComputedStyle(textarea).zoom) || 1;
                  const padding = parseFloat(getComputedStyle(textarea).paddingTop) || 0;
                  const gutterPadding = parseFloat(getComputedStyle(gutter).paddingTop) || 0;
                  const read = () => ({
                    gutterTop: gutter.getBoundingClientRect().top + gutterPadding * zoom,
                    bodyTop: textarea.getBoundingClientRect().top + padding * zoom
                      - (textarea.scrollTop % lineHeight) * zoom,
                    lines: gutter.textContent.trim().split('\\n').map(Number),
                    scrollTop: textarea.scrollTop,
                    scrollHeight: textarea.scrollHeight,
                    clientHeight: textarea.clientHeight,
                    lineHeight,
                    zoom
                  });
                  const first = read();
                  textarea.scrollTop = textarea.scrollHeight;
                  textarea.dispatchEvent(new Event('scroll'));
                  const last = read();
                  const lastGutterTop = last.gutterTop + (last.lines.length - 1) * lineHeight * zoom;
                  const lineCount = textarea.value.split('\\n').length;
                  const lastBodyTop = textarea.getBoundingClientRect().top + padding * zoom
                    + ((lineCount - 1) * lineHeight - textarea.scrollTop) * zoom;
                  return {first, last: {...last, lastGutterTop, lastBodyTop, lineCount}};
                }"""
            )
            assert abs(line_alignment["first"]["gutterTop"] - line_alignment["first"]["bodyTop"]) <= 1, line_alignment
            assert abs(line_alignment["last"]["lastGutterTop"] - line_alignment["last"]["lastBodyTop"]) <= 1, line_alignment
            assert line_alignment["last"]["lines"][-1] == line_alignment["last"]["lineCount"], line_alignment
        finally:
            context.close()


def test_qin688_real_browser_editor_states_and_pdf(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    """真实点击查找、替换、缩放、复制、Markdown、保存与四类文档状态。"""
    runtime = _runtime(tmp_path, monkeypatch)
    with TestClient(create_app()) as client:
        context, page = _open_page(
            client,
            chrome_browser,
            (1440, 900),
            ["qin688_text", "qin688_large", "qin688_missing", "qin688_remote", "qin688_pdf"],
        )
        try:
            _open_detail(page, "qin688_text")
            page.locator("[data-detail-text-viewer]").wait_for(state="visible", timeout=30000)

            search = page.locator("[data-detail-text-search]")
            search.fill("alpha")
            assert page.locator("[data-detail-text-match-count]").inner_text() == "1 / 2"
            page.locator("[data-detail-text-find-next]").click()
            selected = page.locator("[data-detail-text-viewer]").evaluate(
                "el => el.value.slice(el.selectionStart, el.selectionEnd)"
            )
            assert selected == "alpha"

            page.locator("[data-detail-text-edit]").click()
            editor = page.locator("[data-detail-text-editor]")
            editor.wait_for(state="visible", timeout=15000)
            write_state = page.locator(".asset-detail-console-write-state.is-editable")
            assert write_state.inner_text() == "编辑中"
            page.locator("[data-detail-text-replace]").fill("omega")
            page.locator("[data-detail-text-replace-all]").click()
            assert "omega omega" in editor.input_value()
            assert "alpha" not in editor.input_value()
            page.locator("[data-detail-text-search]").fill("Line 07 — MIDNIGHT telemetry")
            page.locator("[data-detail-text-replace]").fill("Line 07 single replacement")
            page.locator("[data-detail-text-replace-one]").click()
            assert "Line 07 single replacement" in editor.input_value()

            def select_text(text: str) -> None:
                editor.evaluate(
                    """(el, value) => {
                      const start = el.value.indexOf(value);
                      if (start < 0) throw new Error(`missing selection text: ${value}`);
                      el.focus(); el.setSelectionRange(start, start + value.length);
                    }""",
                    text,
                )

            select_text("selected fragment")
            page.locator('[data-detail-markdown="bold"]').click()
            assert "**selected fragment**" in editor.input_value()
            select_text("italic fragment")
            page.locator('[data-detail-markdown="italic"]').click()
            assert "*italic fragment*" in editor.input_value()
            select_text("Chapter title")
            page.locator('[data-detail-markdown="heading-1"]').click()
            assert "# Chapter title" in editor.input_value()
            select_text("Subsection title")
            page.locator('[data-detail-markdown="heading-2"]').click()
            assert "## Subsection title" in editor.input_value()
            select_text("List entry")
            page.locator('[data-detail-markdown="list"]').click()
            assert "- List entry" in editor.input_value()

            page.locator('[data-detail-text-zoom="1"]').click()
            zoom = editor.evaluate("el => Number.parseFloat(getComputedStyle(el).zoom)")
            assert zoom > 1, zoom
            zoom_layout = page.evaluate(
                """() => {
                  const grid = document.querySelector('[data-detail-text-grid]');
                  const textarea = grid.querySelector('[data-detail-text-editor]');
                  const gutter = grid.querySelector('[data-detail-text-gutter]');
                  const lineHeight = Number(grid.dataset.detailTextLineHeight || 24);
                  const zoom = Number.parseFloat(getComputedStyle(textarea).zoom) || 1;
                  const padding = parseFloat(getComputedStyle(textarea).paddingTop) || 0;
                  const gutterPadding = parseFloat(getComputedStyle(gutter).paddingTop) || 0;
                  const gutterTop = () => gutter.getBoundingClientRect().top + gutterPadding * zoom;
                  textarea.scrollTop = 0;
                  textarea.dispatchEvent(new Event('scroll'));
                  const firstDiffPx = Math.abs(gutterTop() - textarea.getBoundingClientRect().top - padding * zoom);
                  textarea.scrollTop = textarea.scrollHeight;
                  textarea.dispatchEvent(new Event('scroll'));
                  const gutterLines = gutter.textContent.trim().split('\\n').map(Number);
                  const lineCount = textarea.value.split('\\n').length;
                  const lastGutterTop = gutterTop() + (gutterLines.length - 1) * lineHeight * zoom;
                  const lastEditorTop = textarea.getBoundingClientRect().top + padding * zoom
                    + ((lineCount - 1) * lineHeight - textarea.scrollTop) * zoom;
                  return {
                    overflow: Math.max(grid.scrollWidth - grid.clientWidth,
                      textarea.scrollWidth - textarea.clientWidth),
                    firstDiffPx,
                    lastDiffPx: Math.abs(lastGutterTop - lastEditorTop),
                    lastGutterLine: gutterLines.at(-1),
                    lineCount
                  };
                }"""
            )
            assert zoom_layout["overflow"] <= 1, zoom_layout
            assert zoom_layout["firstDiffPx"] <= 1, zoom_layout
            assert zoom_layout["lastDiffPx"] <= 1, zoom_layout
            assert zoom_layout["lastGutterLine"] == zoom_layout["lineCount"], zoom_layout
            page.locator("[data-detail-text-copy]").click()
            page.wait_for_function(
                "async () => (await navigator.clipboard.readText()).includes('**selected fragment**')",
                timeout=10000,
            )
            copied = page.evaluate("() => navigator.clipboard.readText()")
            assert "**selected fragment**" in copied

            with page.expect_response(
                lambda response: response.request.method == "PATCH"
                and "/api/asset-content" in response.url,
                timeout=30000,
            ) as save_response:
                page.locator("[data-detail-text-save]").click()
            response = save_response.value
            assert response.status == 200, response.status
            saved_bytes = runtime["text_path"].read_bytes()
            assert saved_bytes.startswith(b"\xef\xbb\xbf")
            assert b"**selected fragment**" in saved_bytes
            assert b"omega omega" in saved_bytes

            # 原文件消失时显示可重试错误；远程与超上限正文保持只读。
            page.locator("[data-detail-viewer-close]").click()
            page.locator('[data-registry-card="qin688_missing"]').click()
            page.keyboard.press("Backquote")
            page.locator('[role="alert"] strong').filter(has_text="正文读取失败").wait_for(timeout=30000)
            assert page.locator(".asset-detail-document-message.is-error").is_visible()
            assert page.locator("[data-detail-text-retry]").is_visible()

            page.locator("[data-detail-viewer-close]").click()
            page.locator('[data-registry-card="qin688_remote"]').click()
            page.keyboard.press("Backquote")
            page.locator('[role="alert"] strong').filter(has_text="正文读取失败").wait_for(timeout=30000)
            assert page.locator(".asset-detail-document-message.is-error").is_visible()
            assert page.locator('[data-detail-text-edit]').count() == 0

            page.locator("[data-detail-viewer-close]").click()
            page.locator('[data-registry-card="qin688_large"]').click()
            page.keyboard.press("Backquote")
            readonly_state = page.locator(".asset-detail-console-write-state.is-readonly")
            readonly_state.wait_for(timeout=30000)
            assert readonly_state.inner_text() == "只读"
            assert page.locator(".asset-detail-console-read-label").inner_text() == "内容超过 4 MB · 截断只读"
            assert "正文已按" in page.locator(".asset-detail-text-notice").inner_text()
            assert page.locator('[data-detail-text-edit][disabled]').is_visible()

            page.locator("[data-detail-viewer-close]").click()
            pdf_responses: list[dict[str, Any]] = []
            page.on(
                "response",
                lambda response: pdf_responses.append(
                    {"url": response.url, "status": response.status,
                     "content_type": response.headers.get("content-type", "")}
                ) if "/api/asset-registry/assets/qin688_pdf/media" in response.url else None,
            )
            page.locator('[data-registry-card="qin688_pdf"]').click()
            page.keyboard.press("Backquote")
            frame = page.locator(".asset-detail-type-pdf .asset-detail-pdf-frame")
            frame.wait_for(state="visible", timeout=30000)
            page.wait_for_function(
                "() => document.querySelector('.asset-detail-pdf-frame')?.getAttribute('src')"
                " === '/api/asset-registry/assets/qin688_pdf/media'",
                timeout=10000,
            )
            page.wait_for_function(
                "() => performance.getEntriesByType('resource').some(entry => entry.name.includes('/api/asset-registry/assets/qin688_pdf/media'))",
                timeout=30000,
            )
            assert pdf_responses, "PDF 媒体端点没有通过真实浏览器请求"
            assert pdf_responses[-1]["status"] == 200, pdf_responses[-1]
            assert pdf_responses[-1]["content_type"].startswith("application/pdf"), pdf_responses[-1]
        finally:
            context.close()
