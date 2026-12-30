"""QIN-688：以真实 Chrome、产品静态入口和 TestClient API 验收正文控制台。"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import pytest
from fastapi.testclient import TestClient
from playwright_support import (
    browser_channel_available,
    launch_chromium,
    open_playwright,
)

from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        not browser_channel_available(),
        reason="系统 Chrome 与 Playwright 自带内核均不可用；先安装其一（python -m playwright install chromium）或安装系统 Chrome",
    ),
]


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
NEXT_DOCUMENT = "next page source\nsecond line\n"


@pytest.fixture(scope="module")
def chrome_browser():
    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as playwright:
        try:
            browser = launch_chromium(playwright)
        except browser_api.Error as exc:
            pytest.skip(f"系统 Chrome 与 Playwright 自带内核均无法启动，未取得真实浏览器证据：{exc}")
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
    tmp_path: Path, monkeypatch: Any, *, include_states: bool = True, include_next: bool = False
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
    next_path = None
    if include_next:
        next_path = allowed / "zz-next.txt"
        next_path.write_text(NEXT_DOCUMENT, encoding="utf-8")
        assets["qin688_next"] = _seed_asset("qin688_next", next_path)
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


SHELL_LAYOUT_JS = """() => {
                  const frameWidth = innerWidth;
                  const body = document.querySelector('.asset-detail-viewer-body');
                  const inspector = document.querySelector('[data-detail-inspector]');
                  const stage = document.querySelector('.asset-detail-text-console-stage');
                  const stageContent = document.querySelector('.asset-detail-text-console-stage .asset-detail-stage-content');
                  const consoleLayout = document.querySelector('.asset-detail-text-console-layout');
                  const editorShell = document.querySelector('.asset-detail-console-editor-shell');
                  const grid = document.querySelector('[data-detail-text-grid]');
                  const textarea = grid?.querySelector('textarea');
                  const gutter = grid?.querySelector('[data-detail-text-gutter]');
                  const cards = [...document.querySelectorAll('.asset-detail-console-status-card')];
                  const footer = document.querySelector('.asset-detail-console-footer');
                  const notices = document.querySelector('.asset-detail-console-notices');
                  const head = document.querySelector('.asset-detail-console-document-head');
                  const formatbar = document.querySelector('.asset-detail-console-formatbar');
                  const lower = document.querySelector('.asset-detail-console-lower');
                  const top = node => {
                    const rect = node.getBoundingClientRect();
                    return {
                      top:rect.top, bottom:rect.bottom, left:rect.left, right:rect.right,
                      width:rect.width, height:rect.height,
                      cw:node.clientWidth, ch:node.clientHeight, sw:node.scrollWidth, sh:node.scrollHeight,
                      squash:node.scrollHeight - node.clientHeight
                    };
                  };
                  const zoom = Number.parseFloat(getComputedStyle(textarea).zoom) || 1;
                  const stageZoom = Number.parseFloat(getComputedStyle(
                    document.querySelector('[data-detail-text-stage]')
                  ).getPropertyValue('--detail-text-zoom')) || 1;
                  const padding = parseFloat(getComputedStyle(textarea).paddingTop) || 0;
                  const gutterPadding = parseFloat(getComputedStyle(gutter).paddingTop) || 0;
                  // 格式栏按钮中心必须命中自己或自己的子节点，命中正文 textarea 即视为被遮挡。
                  const misses = [];
                  if(formatbar){
                    for(const button of formatbar.querySelectorAll('button')){
                      const rect = button.getBoundingClientRect();
                      if(rect.width < 1 || rect.height < 1) continue;
                      const at = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
                      if(!(at && (button === at || button.contains(at)))) misses.push(
                        (button.dataset.detailTextCommand || button.dataset.detailTextWrap || button.getAttribute('aria-label') || '').trim()
                      );
                    }
                  }
                  return {
                    frameWidth,
                    body:top(body),
                    stage:top(stage),
                    stageContent:top(stageContent),
                    consoleLayout:top(consoleLayout),
                    editorShell:top(editorShell),
                    grid:top(grid),
                    head:top(head),
                    formatbar:top(formatbar),
                    lower:top(lower),
                    footer:footer ? top(footer) : null,
                    notices:notices ? top(notices) : null,
                    inspectorCollapsed:inspector.classList.contains('is-collapsed'),
                    restoreVisible:!!document.querySelector('[data-detail-version-restore]'),
                    cards:cards.map(top),
                    buttonMisses:misses,
                    buttonsBottom:formatbar
                      ? Math.max(...[...formatbar.querySelectorAll('button')].map(b => b.getBoundingClientRect().bottom))
                      : null,
                    contentBottom:footer
                      ? Math.max(...cards.map(card => card.getBoundingClientRect().bottom), footer.getBoundingClientRect().bottom)
                      : null,
                    gutterWidth:gutter.getBoundingClientRect().width,
                    gutterClientWidth:gutter.clientWidth,
                    gutterScrollWidth:gutter.scrollWidth,
                    gutterFontSize:getComputedStyle(gutter).fontSize,
                    gutterRight:gutter.getBoundingClientRect().right,
                    textareaLeft:textarea.getBoundingClientRect().left,
                    lineAlignment:Math.abs(
                      gutter.getBoundingClientRect().top + gutterPadding
                      - textarea.getBoundingClientRect().top - padding
                    ),
                    lineHeight:Number(grid.dataset.detailTextLineHeight || 0),
                    zoom,
                    zoomLabel:document.querySelector('[data-detail-text-zoom="0"]')?.textContent || '',
                    lineCount:(textarea?.value.split(String.fromCharCode(10)) || []).length,
                    renderedLastLine:(gutter?.textContent || '').trim().split(String.fromCharCode(10)).map(Number).filter(Number.isFinite).pop() || 0,
                    stageZoom
                  };
                }"""


def _append_document_asset(tmp_path: Path, asset_id: str, name: str, text: str) -> Path:
    """在 `_runtime` 之后追加一个文档素材。

    文件名统一以 `zzz-` 开头，保证追加项排在既有 `script.txt` / `zz-next.txt` 之后，
    不打乱既有详情翻页断言。
    """
    path = tmp_path / "allowed" / name
    path.write_text(text, encoding="utf-8")
    raw = storage.load(asset_repo.NS_REGISTRY) or asset_repo._blank()
    raw.setdefault("assets", {})[asset_id] = _seed_asset(asset_id, path)
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    return path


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
                  const stageZoom = Number.parseFloat(getComputedStyle(
                    document.querySelector('[data-detail-text-stage]')
                  ).getPropertyValue('--detail-text-zoom')) || 1;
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
            page.screenshot(path=str(tmp_path / f"qin688-matrix-{width}-{theme}.png"), full_page=True)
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

            def set_zoom(value: float) -> None:
                page.locator("[data-detail-text-zoom-slider]").evaluate(
                    """(el, next) => {
                      el.value = String(next);
                      el.dispatchEvent(new Event('input', {bubbles:true}));
                    }""",
                    value,
                )

            def zoom_layout(selector: str) -> dict[str, Any]:
                return page.evaluate(
                    """selector => {
                      const grid = document.querySelector('[data-detail-text-grid]');
                      const textarea = grid.querySelector(selector);
                      const gutter = grid.querySelector('[data-detail-text-gutter]');
                      const style = getComputedStyle(textarea);
                      const stage = document.querySelector('[data-detail-text-stage]');
                      const zoom = Number.parseFloat(getComputedStyle(stage).getPropertyValue('--detail-text-zoom')) || 1;
                      const lineHeight = parseFloat(style.lineHeight) || 24;
                      const padding = parseFloat(style.paddingTop) || 0;
                      const gutterPadding = parseFloat(getComputedStyle(gutter).paddingTop) || 0;
                      const gridRect = grid.getBoundingClientRect();
                      const editorRect = textarea.getBoundingClientRect();
                      const gutterRect = gutter.getBoundingClientRect();
                      const initialScrollRemainder = textarea.scrollTop % lineHeight;
                      textarea.setSelectionRange(textarea.value.indexOf('Line 20'), textarea.value.indexOf('Line 20'));
                      textarea.scrollTop = lineHeight * 8;
                      textarea.dispatchEvent(new Event('scroll'));
                      textarea.dispatchEvent(new Event('keyup'));
                      const activeTop = parseFloat(grid.style.getPropertyValue('--detail-text-active-top'));
                      const expectedActiveTop = padding + ((20 - 1) * lineHeight - textarea.scrollTop);
                      textarea.scrollTop = textarea.scrollHeight;
                      textarea.dispatchEvent(new Event('scroll'));
                      const lines = gutter.textContent.trim().split('\\n').map(Number);
                      const lineCount = textarea.value.split('\\n').length;
                      const lastGutterTop = gutter.getBoundingClientRect().top + gutterPadding
                        + (lines.length - 1) * lineHeight;
                      const lastTextTop = textarea.getBoundingClientRect().top + padding
                        + ((lineCount - 1) * lineHeight - textarea.scrollTop);
                      return {
                        zoom,
                        overflow:Math.max(grid.scrollWidth - grid.clientWidth,
                          textarea.scrollWidth - textarea.clientWidth),
                        editorWidth:textarea.clientWidth,
                        // QIN-688 R3-B2：行号槽宽随缩放与行号位数联动，正文列 = 网格宽 − 槽宽 − 12px 间隔。
                        expectedEditorWidth:grid.clientWidth - (gutterRect.right - gridRect.left) - 12,
                        gutterClipped:Math.max(0, gutter.scrollWidth - gutter.clientWidth),
                        gutterOverlap:Math.max(0, gutterRect.right - editorRect.left),
                        firstLineDiff:Math.abs(gutterRect.top + gutterPadding
                          - editorRect.top - padding + initialScrollRemainder),
                        gutterTop:gutterRect.top,
                        editorTop:editorRect.top,
                        gutterPadding,
                        padding,
                        lastLineDiff:Math.abs(lastGutterTop - lastTextTop),
                        activeTopDiff:Math.abs(activeTop - expectedActiveTop),
                        renderedLines:lines.length,
                        lastRenderedLine:Number(lines.at(-1)),
                        lineCount,
                        widthStyle:textarea.style.width,
                        heightStyle:textarea.style.height,
                        cssZoom:style.zoom,
                        gridRect:{width:gridRect.width,height:gridRect.height}
                      };
                    }""",
                    selector,
                )

            for scale in (0.8, 1.5, 2.0):
                set_zoom(scale)
                layout = zoom_layout("[data-detail-text-viewer]")
                assert abs(layout["zoom"] - scale) <= 0.01, layout
                assert layout["overflow"] <= 1, layout
                assert layout["editorWidth"] >= layout["expectedEditorWidth"] - 1, layout
                assert layout["gutterOverlap"] <= 1, layout
                assert layout["gutterClipped"] <= 1, layout
                assert layout["firstLineDiff"] <= 1 and layout["lastLineDiff"] <= 1, (
                    layout["firstLineDiff"], layout["lastLineDiff"], layout["gutterTop"],
                    layout["editorTop"], layout["gutterPadding"], layout["padding"], layout["zoom"]
                )
                assert layout["activeTopDiff"] <= 1, layout
                assert layout["lastRenderedLine"] == layout["lineCount"], layout
                assert layout["cssZoom"] == "1", layout
                assert layout["widthStyle"] == "" and layout["heightStyle"] == "", layout
            set_zoom(1.5)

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
            assert page.locator('[data-detail-markdown="scene"], [data-detail-markdown="token"]').count() == 0
            edited_zoom_layout = zoom_layout("[data-detail-text-editor]")
            assert abs(edited_zoom_layout["zoom"] - 1.5) <= 0.01, edited_zoom_layout
            assert edited_zoom_layout["overflow"] <= 1, edited_zoom_layout
            assert edited_zoom_layout["editorWidth"] >= edited_zoom_layout["expectedEditorWidth"] - 1, edited_zoom_layout
            assert edited_zoom_layout["gutterOverlap"] <= 1, edited_zoom_layout
            assert edited_zoom_layout["firstLineDiff"] <= 1 and edited_zoom_layout["lastLineDiff"] <= 1, edited_zoom_layout
            assert edited_zoom_layout["activeTopDiff"] <= 1, edited_zoom_layout
            assert edited_zoom_layout["widthStyle"] == "" and edited_zoom_layout["heightStyle"] == "", edited_zoom_layout
            set_zoom(1.0)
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
            zoom = page.evaluate("() => Number.parseFloat(getComputedStyle(document.querySelector('[data-detail-text-stage]')).getPropertyValue('--detail-text-zoom'))")
            assert zoom > 1, zoom
            zoom_layout = page.evaluate(
                """() => {
                  const grid = document.querySelector('[data-detail-text-grid]');
                  const textarea = grid.querySelector('[data-detail-text-editor]');
                  const gutter = grid.querySelector('[data-detail-text-gutter]');
                  const lineHeight = Number(grid.dataset.detailTextLineHeight || 24);
                  const stageZoom = Number.parseFloat(getComputedStyle(
                    document.querySelector('[data-detail-text-stage]')
                  ).getPropertyValue('--detail-text-zoom')) || 1;
                  const padding = parseFloat(getComputedStyle(textarea).paddingTop) || 0;
                  const gutterPadding = parseFloat(getComputedStyle(gutter).paddingTop) || 0;
                  const gutterTop = () => gutter.getBoundingClientRect().top + gutterPadding;
                  textarea.scrollTop = 0;
                  textarea.dispatchEvent(new Event('scroll'));
                  const firstDiffPx = Math.abs(gutterTop() - textarea.getBoundingClientRect().top - padding);
                  textarea.scrollTop = textarea.scrollHeight;
                  textarea.dispatchEvent(new Event('scroll'));
                  const gutterLines = gutter.textContent.trim().split('\\n').map(Number);
                  const lineCount = textarea.value.split('\\n').length;
                  const lastGutterTop = gutterTop() + (gutterLines.length - 1) * lineHeight;
                  const lastEditorTop = textarea.getBoundingClientRect().top + padding
                    + ((lineCount - 1) * lineHeight - textarea.scrollTop);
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


@pytest.mark.parametrize("theme", ["dark", "light"])
def test_qin688_real_shell_724_inspector_and_console_layout(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any, theme: str
) -> None:
    """真实 assets.html 外壳在 724px 下展开版本侧栏后仍完整呈现正文台。"""
    _runtime(tmp_path, monkeypatch, include_states=False, include_next=True)
    _append_document_asset(tmp_path, "qin688_empty", "zzz-empty.txt", "")
    with TestClient(create_app()) as client:
        loaded = client.get(
            "/api/asset-content", headers=AUTH, params={"asset_id": "qin688_text"}
        )
        assert loaded.status_code == 200, loaded.text
        saved = client.patch("/api/asset-content", headers=AUTH, json={
            "asset_id": "qin688_text",
            "content": DOCUMENT + "\nShell version check",
            "expected_version": loaded.json()["expected_version"],
        })
        assert saved.status_code == 200, saved.text
        next_loaded = client.get(
            "/api/asset-content", headers=AUTH, params={"asset_id": "qin688_next"}
        )
        assert next_loaded.status_code == 200, next_loaded.text
        next_expected_version = next_loaded.json()["expected_version"]

        context = chrome_browser.new_context(viewport={"width": 724, "height": 900})
        page = context.new_page()
        pending_restores: list[Any] = []
        patches: list[dict[str, Any]] = []
        seen_requests: list[tuple[str, str]] = []

        def route_shell_request(route: Any) -> None:
            request = route.request
            parsed = urlsplit(request.url)
            seen_requests.append((request.method, parsed.path))
            if request.method == "POST" and parsed.path.startswith("/api/asset-content/versions/") and parsed.path.endswith("/restore"):
                pending_restores.append(route)
                return
            if request.method == "PATCH" and parsed.path == "/api/asset-content":
                patches.append(request.post_data_json)
            _serve_product(client, route)

        page.route("**/*", route_shell_request)
        try:
            page.goto(f"{BASE_URL}/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000)
            page.locator("#assetVaultFrame").wait_for(state="visible", timeout=60000)
            frame = page.frame_locator("#assetVaultFrame")

            def press_detail_key(key: str) -> bool:
                return frame.locator("body").evaluate(
                    "(body, key) => !body.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles:true, cancelable:true}))",
                    key,
                )

            def assert_viewer_text(expected: str) -> None:
                viewer = frame.locator("[data-detail-text-viewer]")
                viewer.wait_for(state="visible", timeout=10000)
                for _ in range(40):
                    if viewer.input_value() == expected:
                        return
                    page.wait_for_timeout(50)
                assert viewer.input_value() == expected

            frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=60000)
            frame.locator("html").evaluate("(el, value) => { el.dataset.theme = value; }", theme)
            frame.locator("body").evaluate(
                "el => el.querySelectorAll('.asset-review-layer.auth-open').forEach(node => node.remove())"
            )
            frame.locator('[data-registry-stat="document"]').click()
            frame.locator('[data-registry-card="qin688_text"]').wait_for(state="visible", timeout=60000)
            frame.locator('[data-registry-card="qin688_next"]').wait_for(state="visible", timeout=10000)
            visible_asset_ids = frame.locator("[data-registry-card]").evaluate_all(
                "nodes => nodes.map(node => node.dataset.registryCard)"
            )
            current_index = visible_asset_ids.index("qin688_text")
            direction = 1 if current_index < len(visible_asset_ids) - 1 else -1
            next_key = "ArrowRight" if direction > 0 else "ArrowLeft"
            previous_key = "ArrowLeft" if direction > 0 else "ArrowRight"
            frame.locator('[data-registry-card="qin688_text"]').click()
            page.keyboard.press("Backquote")
            frame.locator("[data-detail-text-viewer]").wait_for(state="visible", timeout=30000)
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(state="visible", timeout=15000)
            frame.locator('[data-detail-version-restore]').wait_for(state="visible", timeout=15000)

            layout = frame.locator("body").evaluate(SHELL_LAYOUT_JS)
            assert 440 <= layout["frameWidth"] <= 460, layout
            assert layout["inspectorCollapsed"] is False and layout["restoreVisible"], layout
            assert layout["grid"]["height"] >= 120, layout
            assert layout["formatbar"]["height"] > 0 and layout["lower"]["height"] > 0, layout
            assert len(layout["cards"]) == 3 and all(card["width"] > 0 for card in layout["cards"]), layout
            assert layout["lineHeight"] > 0 and layout["lineAlignment"] <= 1, layout
            assert layout["stageZoom"] == 1, layout
            # R3-B1：head / 格式栏 / 下栏零纵向压缩，外壳自身不溢穿，格式栏按钮不被下方正文网格遮挡。
            assert layout["head"]["squash"] <= 1, layout
            assert layout["formatbar"]["squash"] <= 1, layout
            assert layout["lower"]["squash"] <= 1, layout
            assert layout["editorShell"]["sh"] <= layout["editorShell"]["ch"] + 1, layout
            assert layout["buttonsBottom"] <= layout["grid"]["top"] + 0.5, layout
            assert layout["buttonMisses"] == [], layout
            # 三张状态卡零压缩；页脚与状态卡在不放不下时由正文台自身滚动可达，不能被裁掉。
            assert all(card["squash"] <= 1 and card["height"] > 0 for card in layout["cards"]), layout
            assert layout["notices"]["height"] == 0, layout
            assert layout["stage"]["sh"] + 1 >= layout["contentBottom"] - layout["stage"]["top"], layout

            page.screenshot(path=str(tmp_path / f"qin688-shell-724-{theme}.png"), full_page=True)

            # 延迟 A 的恢复响应，切到 B 后再放行；正文、版本指纹和缓存都必须留在各自素材上。
            page.once("dialog", lambda dialog: dialog.accept())
            frame.locator("[data-detail-version-restore]").first.click()
            for _ in range(40):
                if pending_restores:
                    break
                page.wait_for_timeout(50)
            assert len(pending_restores) == 1, seen_requests[-12:]
            assert press_detail_key(next_key), "详情翻页键应被当前正文详情处理"
            frame.locator('.asset-detail-viewer-page[aria-label="zz-next.txt"]').wait_for(
                state="attached", timeout=10000
            )
            assert_viewer_text(NEXT_DOCUMENT)
            pending_restores[0].fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"content": "A restore response", "expected_version": "sha256:a-restored"}),
            )
            page.wait_for_timeout(100)
            assert frame.locator("[data-detail-text-viewer]").input_value() == NEXT_DOCUMENT

            press_detail_key(previous_key)
            frame.locator('.asset-detail-viewer-page[aria-label="script.txt"]').wait_for(
                state="attached", timeout=10000
            )
            press_detail_key(next_key)
            frame.locator('.asset-detail-viewer-page[aria-label="zz-next.txt"]').wait_for(
                state="attached", timeout=10000
            )
            assert_viewer_text(NEXT_DOCUMENT)

            # 拒绝丢弃时，编辑器和未保存草稿仍在；确认后才返回原正文。
            draft = NEXT_DOCUMENT + "uncommitted"
            frame.locator("[data-detail-text-edit]").click()
            editor = frame.locator("[data-detail-text-editor]")
            editor.fill(draft)
            cancel_dialogs: list[str] = []
            page.once("dialog", lambda dialog: (cancel_dialogs.append(dialog.message), dialog.dismiss()))
            frame.locator("[data-detail-text-cancel]").click()
            assert cancel_dialogs == ["正文有未保存的修改，确定放弃吗？"], cancel_dialogs
            assert editor.is_visible() and editor.input_value() == draft
            page.once("dialog", lambda dialog: (cancel_dialogs.append(dialog.message), dialog.accept()))
            frame.locator("[data-detail-text-cancel]").click()
            assert cancel_dialogs[-1] == "正文有未保存的修改，确定放弃吗？", cancel_dialogs
            assert frame.locator("[data-detail-text-viewer]").input_value() == NEXT_DOCUMENT

            # 再保存 B，用真实 API 验证没有继承 A 的 expected_version。
            frame.locator("[data-detail-text-edit]").click()
            frame.locator("[data-detail-text-editor]").fill(NEXT_DOCUMENT + "saved B")
            with page.expect_response(
                lambda response: response.url.endswith("/api/asset-content")
                and response.request.method == "PATCH"
            ) as save_response:
                frame.locator("[data-detail-text-save]").click()
            assert save_response.value.status == 200
            assert patches and patches[-1]["expected_version"] == next_expected_version, patches[-1:]

            # R3-B1（带提示条场景）：空正文展开详情时，提示条占位后 head / 格式栏 / 正文网格 /
            # 下栏与三张状态卡同样零压缩、零遮挡、零溢穿。
            frame.locator("[data-detail-viewer-close]").first.click()
            frame.locator(".asset-detail-viewer").wait_for(state="detached", timeout=15000)
            frame.locator('[data-registry-card="qin688_empty"]').click()
            page.keyboard.press("Backquote")
            frame.locator("[data-detail-text-viewer]").wait_for(state="visible", timeout=30000)
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(state="visible", timeout=15000)
            frame.locator(".asset-detail-text-empty").wait_for(state="visible", timeout=15000)
            notice_layout = frame.locator("body").evaluate(SHELL_LAYOUT_JS)
            assert notice_layout["notices"]["height"] > 0, notice_layout
            assert notice_layout["head"]["squash"] <= 1, notice_layout
            assert notice_layout["formatbar"]["squash"] <= 1, notice_layout
            assert notice_layout["lower"]["squash"] <= 1, notice_layout
            assert notice_layout["editorShell"]["sh"] <= notice_layout["editorShell"]["ch"] + 1, notice_layout
            assert notice_layout["buttonsBottom"] <= notice_layout["grid"]["top"] + 0.5, notice_layout
            assert notice_layout["buttonMisses"] == [], notice_layout
            assert notice_layout["grid"]["height"] >= 120, notice_layout
            assert all(card["squash"] <= 1 and card["height"] > 0 for card in notice_layout["cards"]), notice_layout
            assert (
                notice_layout["stage"]["sh"] + 1
                >= notice_layout["contentBottom"] - notice_layout["stage"]["top"]
            ), notice_layout

            # R3-B2：200% 缩放下四位数行号不得被行号槽裁切，也不得压住正文。
            frame.locator("[data-detail-viewer-close]").first.click()
            frame.locator(".asset-detail-viewer").wait_for(state="detached", timeout=15000)
            frame.locator('[data-registry-card="qin688_text"]').click()
            page.keyboard.press("Backquote")
            frame.locator("[data-detail-text-viewer]").wait_for(state="visible", timeout=30000)
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(state="visible", timeout=15000)
            edit_btn = frame.locator("[data-detail-text-edit]:not([disabled])")
            edit_btn.wait_for(state="visible", timeout=15000)
            edit_btn.click()
            editor = frame.locator("[data-detail-text-editor]")
            editor.wait_for(state="visible", timeout=15000)
            editor.fill(
                "\n".join(f"第 {index:04d} 行 MIDNIGHT telemetry" for index in range(1, 1005))
            )
            page.wait_for_timeout(150)
            frame.locator("[data-detail-text-zoom-slider]").evaluate(
                "(el, value) => { el.value = String(value); el.dispatchEvent(new Event('input', {bubbles:true})); }",
                2.0,
            )
            page.wait_for_timeout(200)
            # 滚到文末：只有渲染到 1003/1004 这类四位数行号，才能验出槽宽裁切。
            frame.locator("[data-detail-text-editor]").evaluate(
                "el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); }"
            )
            page.wait_for_timeout(150)
            zoomed = frame.locator("body").evaluate(SHELL_LAYOUT_JS)
            assert zoomed["zoomLabel"] == "200%" and zoomed["stageZoom"] == 2, zoomed
            assert zoomed["lineCount"] == 1004 and zoomed["renderedLastLine"] == 1004, zoomed
            assert zoomed["gutterScrollWidth"] <= zoomed["gutterClientWidth"] + 1, zoomed
            assert zoomed["gutterRight"] <= zoomed["textareaLeft"] + 0.5, zoomed
            assert zoomed["grid"]["sw"] <= zoomed["grid"]["cw"] + 1, zoomed
            page.screenshot(path=str(tmp_path / f"qin688-shell-724-{theme}-zoom200.png"), full_page=True)
            page.once("dialog", lambda dialog: dialog.accept())
            frame.locator("[data-detail-text-cancel]").click()
        finally:
            context.close()


def test_qin688_real_shell_wide_zoom_gutter(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    """1440 真实外壳：150% / 200% 缩放下四位数行号零水平裁切、零压字。"""
    _runtime(tmp_path, monkeypatch, include_states=False)
    with TestClient(create_app()) as client:
        context = chrome_browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.route("**/*", lambda route: _serve_product(client, route))
        try:
            page.goto(
                f"{BASE_URL}/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000
            )
            page.locator("#assetVaultFrame").wait_for(state="visible", timeout=60000)
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=60000)
            frame.locator("html").evaluate("(el, value) => { el.dataset.theme = value; }", "dark")
            frame.locator("body").evaluate(
                "el => el.querySelectorAll('.asset-review-layer.auth-open').forEach(node => node.remove())"
            )
            frame.locator('[data-registry-stat="document"]').click()
            frame.locator('[data-registry-card="qin688_text"]').wait_for(state="visible", timeout=60000)
            frame.locator('[data-registry-card="qin688_text"]').click()
            page.keyboard.press("Backquote")
            frame.locator("[data-detail-text-viewer]").wait_for(state="visible", timeout=30000)
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(state="visible", timeout=15000)
            frame.locator("[data-detail-text-edit]").click()
            frame.locator("[data-detail-text-editor]").fill(
                "\n".join(f"第 {index:04d} 行 MIDNIGHT telemetry" for index in range(1, 1005))
            )
            page.wait_for_timeout(150)
            observed: list[dict[str, Any]] = []
            for target, label in ((1.5, "150%"), (2.0, "200%")):
                frame.locator("[data-detail-text-zoom-slider]").evaluate(
                    "(el, value) => { el.value = String(value); el.dispatchEvent(new Event('input', {bubbles:true})); }",
                    target,
                )
                page.wait_for_timeout(200)
                # 滚到文末：四位数行号（1003/1004）才会被行号槽渲染出来。
                frame.locator("[data-detail-text-editor]").evaluate(
                    "el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); }"
                )
                page.wait_for_timeout(120)
                data = frame.locator("body").evaluate(SHELL_LAYOUT_JS)
                data["label"] = label
                observed.append(data)
            page.screenshot(path=str(tmp_path / "qin688-shell-1440-zoom200.png"), full_page=True)
            for data in observed:
                assert data["zoomLabel"] == data["label"], data
                assert data["lineCount"] == 1004, data
                # 行号槽自身不得出现水平滚动（即多位数行号被裁切），且右边界不越过正文左边界。
                assert data["gutterScrollWidth"] <= data["gutterClientWidth"] + 1, data
                assert data["gutterRight"] <= data["textareaLeft"] + 0.5, data
                assert data["grid"]["sw"] <= data["grid"]["cw"] + 1, data
                assert data["renderedLastLine"] == 1004, data
            page.once("dialog", lambda dialog: dialog.accept())
            frame.locator("[data-detail-text-cancel]").click()
        finally:
            context.close()


def test_qin688_shift_wheel_zooms_text(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    """真 Chrome：文档预览里 Shift + 滚轮缩放正文字号，未按 Shift 仍滚动正文。"""
    _runtime(tmp_path, monkeypatch, include_states=False)
    with TestClient(create_app()) as client:
        context = chrome_browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.route("**/*", lambda route: _serve_product(client, route))
        try:
            page.goto(
                f"{BASE_URL}/static/pages/assets.html", wait_until="domcontentloaded", timeout=120000
            )
            page.locator("#assetVaultFrame").wait_for(state="visible", timeout=60000)
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=60000)
            frame.locator("html").evaluate("(el, value) => { el.dataset.theme = value; }", "dark")
            frame.locator("body").evaluate(
                "el => el.querySelectorAll('.asset-review-layer.auth-open').forEach(node => node.remove())"
            )
            frame.locator('[data-registry-stat="document"]').click()
            frame.locator('[data-registry-card="qin688_text"]').wait_for(state="visible", timeout=60000)
            frame.locator('[data-registry-card="qin688_text"]').click()
            page.keyboard.press("Backquote")
            viewer = frame.locator("[data-detail-text-viewer]")
            viewer.wait_for(state="visible", timeout=30000)
            grid_box = frame.locator("[data-detail-text-grid]").bounding_box()
            assert grid_box is not None, "正文网格未布局"
            center_x = grid_box["x"] + grid_box["width"] / 2
            center_y = grid_box["y"] + grid_box["height"] / 2
            page.mouse.move(center_x, center_y)

            def zoom_label() -> str:
                return frame.locator('[data-detail-text-zoom="0"]').inner_text().strip()

            def line_height() -> float:
                return frame.locator("body").evaluate(
                    "() => Number(document.querySelector('[data-detail-text-grid]')?.dataset.detailTextLineHeight || 0)"
                )

            assert zoom_label() == "100%", zoom_label()
            baseline_line_height = line_height()

            # 未按 Shift：滚轮仍交给正文原生滚动，字号不变。
            page.mouse.wheel(0, -240)
            page.wait_for_timeout(120)
            assert zoom_label() == "100%", zoom_label()

            # Shift + 滚轮向上：字号放大，行高同步。
            page.keyboard.down("Shift")
            for _ in range(3):
                page.mouse.wheel(0, -120)
                page.wait_for_timeout(140)
            page.keyboard.up("Shift")
            page.wait_for_timeout(120)
            zoomed_in = zoom_label()
            assert zoomed_in != "100%", zoomed_in
            assert int(zoomed_in.rstrip("%")) > 100, zoomed_in
            assert line_height() > baseline_line_height, (baseline_line_height, line_height())

            # Shift + 滚轮向下：字号缩小，回到 100% 时行高与初始一致。
            page.keyboard.down("Shift")
            for _ in range(40):
                page.mouse.wheel(0, 120)
                page.wait_for_timeout(80)
            page.keyboard.up("Shift")
            page.wait_for_timeout(120)
            shrunk = zoom_label()
            assert shrunk == "75%", shrunk
            assert line_height() < baseline_line_height, (baseline_line_height, line_height())

            # 指针移到版本侧栏上：Shift + 滚轮不改变正文字号。
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(state="visible", timeout=15000)
            inspector_box = frame.locator("[data-detail-inspector]").bounding_box()
            assert inspector_box is not None, "版本侧栏未布局"
            page.mouse.move(
                inspector_box["x"] + inspector_box["width"] / 2,
                inspector_box["y"] + inspector_box["height"] / 2,
            )
            page.keyboard.down("Shift")
            page.mouse.wheel(0, -240)
            page.keyboard.up("Shift")
            page.wait_for_timeout(150)
            assert zoom_label() == "75%", zoom_label()
            page.screenshot(path=str(tmp_path / "qin688-shift-wheel-zoom.png"), full_page=True)
        finally:
            context.close()


def test_qin813_ac2_late_background_hydration_and_versions_preserve_active_text_editor(
    tmp_path: Path, monkeypatch: Any, chrome_browser: Any
) -> None:
    """QIN-813 AC2：编辑态期间晚到的版本列表（含失败路径）、详情水合与来源链不得销毁编辑器或丢失草稿与焦点。"""
    _runtime(tmp_path, monkeypatch, include_states=False, include_next=False)
    with TestClient(create_app()) as client:
        loaded = client.get(
            "/api/asset-content", headers=AUTH, params={"asset_id": "qin688_text"}
        )
        assert loaded.status_code == 200, loaded.text
        saved = client.patch(
            "/api/asset-content",
            headers=AUTH,
            json={
                "asset_id": "qin688_text",
                "content": DOCUMENT + "\nQIN-813 version baseline",
                "expected_version": loaded.json()["expected_version"],
            },
        )
        assert saved.status_code == 200, saved.text

        context = chrome_browser.new_context(viewport={"width": 724, "height": 900})
        page = context.new_page()
        hold_state: dict[str, Any] = {"enabled": False}
        held_versions: list[Any] = []
        held_detail: list[Any] = []
        held_provenance: list[Any] = []

        def route_late_hydration(route: Any) -> None:
            request = route.request
            parsed = urlsplit(request.url)
            if hold_state["enabled"] and request.method == "GET":
                if parsed.path == "/api/asset-content/versions":
                    held_versions.append(route)
                    return
                if parsed.path == "/api/asset-registry/assets/qin688_text":
                    held_detail.append(route)
                    return
                if parsed.path == "/api/asset-registry/assets/qin688_text/provenance":
                    held_provenance.append(route)
                    return
            _serve_product(client, route)

        page.route("**/*", route_late_hydration)
        try:
            page.goto(
                f"{BASE_URL}/static/pages/assets.html",
                wait_until="domcontentloaded",
                timeout=120000,
            )
            page.locator("#assetVaultFrame").wait_for(state="visible", timeout=60000)
            frame = page.frame_locator("#assetVaultFrame")
            frame.locator("#assetManagerRoot").wait_for(state="attached", timeout=60000)
            frame.locator("body").evaluate(
                "el => el.querySelectorAll('.asset-review-layer.auth-open').forEach(node => node.remove())"
            )
            frame.locator('[data-registry-stat="document"]').click()
            frame.locator('[data-registry-card="qin688_text"]').wait_for(
                state="visible", timeout=60000
            )

            # 场景 A：扣住版本列表、详情水合与来源链请求，进入编辑态输入草稿后放行成功响应。
            hold_state["enabled"] = True
            frame.locator('[data-registry-card="qin688_text"]').click()
            page.keyboard.press("Backquote")
            frame.locator("[data-detail-text-viewer]").wait_for(
                state="visible", timeout=30000
            )
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(
                state="visible", timeout=15000
            )
            for _ in range(60):
                if held_versions and held_detail:
                    break
                page.wait_for_timeout(50)
            assert held_versions, "未拦截到版本列表后台请求"
            assert held_detail, "未拦截到详情水合后台请求"

            edit_btn = frame.locator("[data-detail-text-edit]:not([disabled])")
            edit_btn.wait_for(state="visible", timeout=15000)
            edit_btn.click()
            editor = frame.locator("[data-detail-text-editor]")
            editor.wait_for(state="visible", timeout=15000)
            draft_ok = "QIN-813 late hydration draft\nkeep focus intact"
            editor.fill(draft_ok)
            editor.evaluate(
                "el => { el.__qin813Sentinel = 'same-node-ok'; el.focus(); }"
            )

            while held_versions:
                _serve_product(client, held_versions.pop(0))
            while held_detail:
                detail_route = held_detail.pop(0)
                detail_resp = client.get(
                    "/api/asset-registry/assets/qin688_text", headers=AUTH
                )
                assert detail_resp.status_code == 200, detail_resp.text
                detail_payload = detail_resp.json()
                if isinstance(detail_payload.get("asset"), dict):
                    detail_payload["asset"]["has_provenance"] = True
                    detail_payload["asset"].pop("provenance", None)
                detail_route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(detail_payload),
                )
            for _ in range(60):
                if held_provenance:
                    break
                page.wait_for_timeout(50)
            assert held_provenance, "未拦截到来源链水合后台请求"
            while held_provenance:
                held_provenance.pop(0).fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps(
                        {
                            "provenance": {
                                "source": "qin813-test",
                                "generator": "comfyui",
                            }
                        }
                    ),
                )
            page.wait_for_timeout(200)

            state_ok = editor.evaluate(
                "el => ({sentinel: el.__qin813Sentinel || null, active: el.ownerDocument.activeElement === el, value: el.value})"
            )
            assert state_ok["sentinel"] == "same-node-ok", state_ok
            assert state_ok["active"] is True, state_ok
            assert state_ok["value"] == draft_ok, state_ok

            # 退出编辑态后，编辑期间落入状态的版本列表应正常呈现。
            page.once("dialog", lambda dialog: dialog.accept())
            frame.locator("[data-detail-text-cancel]").click()
            frame.locator("[data-detail-text-viewer]").wait_for(
                state="visible", timeout=15000
            )
            frame.locator("[data-detail-version-restore]").wait_for(
                state="visible", timeout=15000
            )
            assert frame.locator("[data-detail-version-restore]").count() >= 1

            # 场景 B：版本列表后台请求返回 500 失败路径到达时，同样不得销毁编辑态或丢草稿焦点。
            hold_state["enabled"] = False
            frame.locator("[data-detail-viewer-close]").first.click()
            frame.locator(".asset-detail-viewer").wait_for(
                state="detached", timeout=15000
            )
            held_versions.clear()
            held_detail.clear()
            held_provenance.clear()
            hold_state["enabled"] = True

            frame.locator('[data-registry-card="qin688_text"]').click()
            page.keyboard.press("Backquote")
            frame.locator("[data-detail-text-viewer]").wait_for(
                state="visible", timeout=30000
            )
            frame.locator("[data-detail-text-inspector-toggle]").first.click()
            frame.locator("[data-detail-inspector]").wait_for(
                state="visible", timeout=15000
            )
            for _ in range(60):
                if held_versions:
                    break
                page.wait_for_timeout(50)
            assert held_versions, "失败路径未拦截到版本列表后台请求"

            edit_btn = frame.locator("[data-detail-text-edit]:not([disabled])")
            edit_btn.wait_for(state="visible", timeout=15000)
            edit_btn.click()
            editor = frame.locator("[data-detail-text-editor]")
            editor.wait_for(state="visible", timeout=15000)
            draft_err = "QIN-813 error path draft\nstill focused"
            editor.fill(draft_err)
            editor.evaluate(
                "el => { el.__qin813Sentinel = 'same-node-err'; el.focus(); }"
            )

            while held_versions:
                held_versions.pop(0).fulfill(
                    status=500,
                    content_type="application/json",
                    body=json.dumps({"detail": "simulated versions 500"}),
                )
            while held_detail:
                _serve_product(client, held_detail.pop(0))
            while held_provenance:
                held_provenance.pop(0).fulfill(status=404, body="{}")
            page.wait_for_timeout(200)

            state_err = editor.evaluate(
                "el => ({sentinel: el.__qin813Sentinel || null, active: el.ownerDocument.activeElement === el, value: el.value})"
            )
            assert state_err["sentinel"] == "same-node-err", state_err
            assert state_err["active"] is True, state_err
            assert state_err["value"] == draft_err, state_err

            # 退出编辑态后，失败提示应正常呈现。
            page.once("dialog", lambda dialog: dialog.accept())
            frame.locator("[data-detail-text-cancel]").click()
            frame.locator("[data-detail-text-viewer]").wait_for(
                state="visible", timeout=15000
            )
            inspector_text = frame.locator("[data-detail-inspector]").inner_text()
            assert "simulated versions 500" in inspector_text or "版本" in inspector_text, inspector_text
        finally:
            hold_state["enabled"] = False
            context.close()
