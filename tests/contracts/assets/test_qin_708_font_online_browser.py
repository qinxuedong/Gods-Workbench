# -*- coding: utf-8 -*-
# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# QIN-708：在线字库工作区真实浏览器证据（来源筛选 / 预览开关 / 安装卸载 / 无本地泄露）。

from __future__ import annotations

import hashlib
import http.server
import json
import threading
from pathlib import Path
from typing import Any, Dict

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.fonts import catalog as font_catalog
from gw.fonts import downloader as font_downloader
from gw.fonts import install as font_install

from test_qin_707_font_workspace_browser import (
    PAGE_URL,
    _enter_fonts,
    _open_page,
    _settle_frames,
    _wait_fonts_ready,
    _wait_registry_ready,
    launch_chromium,
    open_playwright,
)

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

pytestmark = pytest.mark.browser

VENDOR_FONTS = Path(__file__).resolve().parents[3] / "web" / "vendor" / "fonts"
ALPHA = (VENDOR_FONTS / "SourceHanSansCN-Normal.otf").read_bytes()
GAMMA = (VENDOR_FONTS / "SourceHanSansCN-Bold.otf").read_bytes()
LICENSE = b"Apache License 2.0 browser fixture"
BODIES = {
    "ofl/Alpha/Alpha-Regular.ttf": ALPHA,
    "ofl/Gamma/Gamma-Bold.ttf": GAMMA,
    "ofl/Alpha/LICENSE.txt": LICENSE,
    "ofl/Gamma/LICENSE.txt": LICENSE,
}


class _Handler(http.server.BaseHTTPRequestHandler):
    fail_alpha = True

    def do_GET(self) -> None:  # noqa: N802 - BaseHTTPRequestHandler 约定
        path = self.path.split("?", 1)[0].lstrip("/")
        if path == "ofl/Alpha/Alpha-Regular.ttf" and _Handler.fail_alpha:
            # 首次预览失败，用于验证失败可见与重试链路。
            _Handler.fail_alpha = False
            self.send_response(503)
            self.end_headers()
            return
        body = BODIES.get(path)
        if body is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: Any) -> None:
        return


INIT_SCRIPT = """
(() => {
    window.__qin708PreviewPosts = 0;
    window.__qin708InstallPosts = 0;
    window.__qin708FontFaces = [];
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const method = String(init?.method || 'GET').toUpperCase();
        if (url.includes('/api/fonts/preview') && method === 'POST') window.__qin708PreviewPosts += 1;
        if (url.includes('/api/fonts/install') && method === 'POST') window.__qin708InstallPosts += 1;
        return realFetch(input, init);
    };
    const RealFontFace = window.FontFace;
    if (typeof RealFontFace === 'function') {
        const WrappedFontFace = function (family, source, descriptors) {
            window.__qin708FontFaces.push(String(family));
            return new RealFontFace(family, source, descriptors);
        };
        WrappedFontFace.prototype = RealFontFace.prototype;
        window.FontFace = WrappedFontFace;
    }
})();
"""


def _sha(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def _family(name: str, category: str, language: int, script: str, path: str, body: bytes, weight: int) -> Dict[str, Any]:
    return {
        "family": name,
        "category": category,
        "categories": [category],
        "languages": [language],
        "scripts": [script],
        "sample_script": script,
        "license": "APACHE2",
        "license_path": path.rsplit("/", 1)[0] + "/LICENSE.txt",
        "license_file": {
            "path": path.rsplit("/", 1)[0] + "/LICENSE.txt",
            "size": len(LICENSE),
            "sha256": _sha(LICENSE),
        },
        "designer": "Browser Fixture",
        "files": [
            {
                "path": path,
                "size": len(body),
                "sha256": _sha(body),
                "style": "normal",
                "weight": weight,
                "axes": [],
                "postscript": [f"{name.replace(' ', '')}-{weight}"],
                "instances": [],
            }
        ],
    }


def _write_index(directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    payload = {
        "schema": 1,
        "repo": "google/fonts",
        "ref": "fixture",
        "commit": "fixture-commit",
        "base_url": "",
        "fallback_base_url": "",
        "languages": [{"id": "en_Latn", "name": "English"}, {"id": "ru_Cyrl", "name": "Russian"}],
        "scripts": ["Latn", "Cyrl"],
        "families": [
            _family("Catalog Alpha", "SANS_SERIF", 0, "Latn", "ofl/Alpha/Alpha-Regular.ttf", ALPHA, 400),
            _family("Catalog Gamma", "SERIF", 1, "Cyrl", "ofl/Gamma/Gamma-Bold.ttf", GAMMA, 700),
        ],
    }
    raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    (directory / "google-fonts.json").write_bytes(raw)
    sources = {
        "schema": 1,
        "version": "fixture-1",
        "indexes": [
            {
                "source": "google/fonts",
                "path": "indexes/google-fonts.json",
                "size": len(raw),
                "sha256": hashlib.sha256(raw).hexdigest(),
            }
        ],
    }
    (directory / "sources.json").write_text(json.dumps(sources), encoding="utf-8")


@pytest.fixture()
def live(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    _Handler.fail_alpha = True
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{httpd.server_port}"
    data = tmp_path / "data"
    data.mkdir()
    roots = tmp_path / "roots"
    roots.mkdir()
    index_dir = tmp_path / "font-indexes"
    _write_index(index_dir)
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(index_dir))
    monkeypatch.setenv("GW_FONT_SOURCE_BASES", base)
    monkeypatch.setenv("GW_OS_FONT_DIR", str(tmp_path / "osfonts"))
    font_catalog.reset_cache()
    font_downloader.reset_runtime_state()
    font_install.reset_reconcile_state()
    try:
        with TestClient(create_app()) as client:
            yield client, {"data": data, "roots": roots, "osfonts": tmp_path / "osfonts"}
    finally:
        httpd.shutdown()
        httpd.server_close()


@pytest.fixture(scope="module")
def browser():
    try:
        from playwright import sync_api as browser_api
    except ImportError as exc:  # pragma: no cover - 环境缺失时跳过
        pytest.skip(f"Playwright 不可用：{exc}")
    with open_playwright(browser_api) as playwright:
        try:
            instance = launch_chromium(playwright)
        except Exception as exc:  # pragma: no cover - 内核缺失时跳过
            pytest.skip(f"浏览器内核不可启动：{exc}")
        try:
            yield instance
        finally:
            instance.close()


def test_online_catalog_preview_install_and_uninstall(browser, live) -> None:
    client, runtime = live
    page = _open_page(browser, client, PAGE_URL, init_script=INIT_SCRIPT)
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 2)

        state = page.evaluate(
            """() => ({
                browse: document.querySelector('[data-fonts-tab-count="browse"]')?.textContent,
                installed: document.querySelector('[data-fonts-tab-count="installed"]')?.textContent,
                rows: document.querySelectorAll('[data-fonts-family-row]').length,
                names: [...document.querySelectorAll('.asset-fonts-row-title strong')].map(node => node.textContent.trim()),
                sources: [...document.querySelectorAll('[data-fonts-filter-source]')].map(node => [
                    node.dataset.fontsFilterSource,
                    node.querySelector('small')?.textContent,
                ]),
                previewChecked: document.querySelector('[data-fonts-preview-toggle]')?.getAttribute('aria-checked'),
            })"""
        )
        assert state["browse"] == "2"
        assert state["installed"] == "0"
        assert state["rows"] == 2
        assert set(state["names"]) == {"Catalog Alpha", "Catalog Gamma"}
        source_counts = dict(state["sources"])
        assert source_counts["google-fonts"] == "2"
        assert source_counts["noto"] == "0"
        assert source_counts["local"] == "0"
        assert state["previewChecked"] == "false", "在线预览必须默认关闭"

        _settle_frames(page)
        assert page.evaluate("() => window.__qin708PreviewPosts") == 0, "预览开关关闭时不得请求字面"
        assert page.evaluate(
            "() => window.__qin708FontFaces.filter(name => String(name).startsWith('gwfont-catalog-')).length"
        ) == 0

        page.locator("[data-fonts-preview-toggle]").click()
        # QIN-709：超过 8 MiB 的字面不再随窗口自动下载，需显式点击预览（本票新增 CTA 入口）。
        cta = page.locator("[data-fonts-preview-cta]")
        if cta.count():
            cta.first.click()
        # 首次 Alpha 预览由 Mock 返回 503：失败必须可见并给出重试。
        page.wait_for_function(
            "() => Boolean(document.querySelector('[data-fonts-face-error-key]:not([hidden])'))",
            timeout=20_000,
        )
        badge_text = page.evaluate(
            "() => document.querySelector('[data-fonts-face-error-key]:not([hidden])')?.textContent.trim()"
        )
        assert badge_text == "预览失败"
        assert not (runtime["data"] / "fonts" / "preview" / f"{_sha(ALPHA)}.ttf").is_file(), "失败不得落缓存"

        # 724px 最窄支持宽度下，失败徽标也必须真实可见（不被响应式规则隐藏）。
        page.set_viewport_size({"width": 724, "height": 900})
        _settle_frames(page)
        narrow = page.evaluate(
            """() => {
                const node = document.querySelector('[data-fonts-face-error-key]:not([hidden])');
                if (!node) return null;
                const rect = node.getBoundingClientRect();
                return {width: rect.width, display: getComputedStyle(node).display};
            }"""
        )
        assert narrow is not None
        assert narrow["display"] != "none", "724 窄屏不得隐藏预览失败徽标"
        assert narrow["width"] > 0
        page.set_viewport_size({"width": 1440, "height": 900})
        _settle_frames(page)

        page.locator('[data-fonts-family-row]:has-text("Catalog Alpha") [data-fonts-detail-open]').first.click()
        page.wait_for_selector("[data-fonts-face-retry]:not([hidden])", timeout=10_000)
        assert "预览失败" in page.locator("[data-fonts-face-status-key]").first.text_content()
        page.locator("[data-fonts-face-retry]:not([hidden])").first.click()
        page.wait_for_function(
            """() => window.__qin708PreviewPosts >= 2
                && document.querySelectorAll('[data-fonts-face-state="ready"]').length >= 2""",
            timeout=20_000,
        )
        assert (runtime["data"] / "fonts" / "preview" / f"{_sha(ALPHA)}.ttf").is_file(), "重试后必须落缓存"
        page.locator("[data-fonts-detail-close]").first.click()
        page.wait_for_function("() => !document.querySelector('[data-fonts-detail-layer]')", timeout=10_000)
        assert page.evaluate("() => window.__qin708PreviewPosts") >= 2

        page.locator('[data-fonts-detail-open]').first.click()
        page.wait_for_selector("[data-fonts-detail]", timeout=10_000)
        page.locator("[data-fonts-install-family]").click()
        page.wait_for_function(
            "() => window.__qin708InstallPosts >= 1 && document.querySelector('[data-fonts-tab-count=\"installed\"]')?.textContent === '1'",
            timeout=20_000,
        )
        assert page.evaluate("() => window.__qin708InstallPosts") >= 1
        assert page.locator('[data-fonts-family-row] [data-fonts-detail-open]').count() == 2
        installed_rows = page.evaluate(
            """() => [...document.querySelectorAll('[data-fonts-family-row]')].filter(
                node => node.textContent.includes('已安装')).length"""
        )
        assert installed_rows == 1
        assert not any(runtime["roots"].rglob("*")), "在线安装不得写入用户素材目录"

        # 详情浮层必须提供系统字体开关，并能对已安装家族真实写入系统目录。
        page.locator('[data-fonts-family-row]:has-text("已安装") [data-fonts-detail-open]').first.click()
        page.wait_for_selector("[data-fonts-family-system]", timeout=10_000)
        assert page.locator("[data-fonts-family-system]").get_attribute("aria-checked") == "false"
        page.locator("[data-fonts-family-system]").click()
        page.wait_for_function(
            """() => document.querySelector('[data-fonts-family-system]')?.getAttribute('aria-checked') === 'true'""",
            timeout=20_000,
        )
        osfonts = runtime["osfonts"]
        assert list(osfonts.glob("gw-*.ttf")), "详情开关必须真实写入系统字体目录"
        page.locator("[data-fonts-detail-close]").first.click()
        page.wait_for_function("() => !document.querySelector('[data-fonts-detail-layer]')", timeout=10_000)

        page.locator('[data-fonts-family-row]:has-text("已安装") [data-fonts-detail-open]').first.click()
        page.wait_for_selector("[data-fonts-uninstall-family]", timeout=10_000)
        page.locator("[data-fonts-uninstall-family]").click()
        page.wait_for_function(
            "() => document.querySelector('[data-fonts-tab-count=\"installed\"]')?.textContent === '0'",
            timeout=20_000,
        )
        assert page.evaluate(
            """() => [...document.querySelectorAll('[data-fonts-family-row]')].filter(
                node => node.textContent.includes('已安装')).length"""
        ) == 0

        # 持久化的系统字体默认值必须在进入工作区时即加载（而非仅打开设置浮层）。
        updated = client.put(
            "/api/fonts/settings", json={"system_install_default": True}, headers=AUTH
        )
        assert updated.status_code == 200
        page.reload(wait_until="domcontentloaded")
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 2)
        page.wait_for_function(
            """() => document.querySelector('[data-fonts-system-fonts]')?.getAttribute('aria-checked') === 'true'""",
            timeout=20_000,
        )
    finally:
        page.close()
