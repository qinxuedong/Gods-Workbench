"""QIN-707 字体库独立工作区：真实 DOM 浏览器契约测试。

覆盖设计表 v2 §6 的浏览器证据（AC1–AC5）：
- AC1：首屏未加载 fonts.js；顶栏「字体」卡与左树 system:fonts 均进入独立工作区且不施加
  registry 筛选；工作区顶部「全部字库（Browse）/ 已安装（Installed）」双页签与顶部搜索框
  （独立用例 test_fonts_top_browse_installed_tabs_and_search 断言切换后列表/计数/选中态/滚动重置）；
  资产库看板页签（registry ↔ fonts）来回切换；外壳 selected_key 与左树高亮；刷新后恢复 fonts 页签；
  嵌入态（vault=1）异步副标题「字体库 · N 个家族」且不出现第二排顶栏；13 卡护栏。
- AC2：筛选栏逐项（分类/语言/文字/来源/显示）；语言按 code/中文名/英文名命中同一族；
  系统字体开关只读且无存储/网络副作用；show=not-installed 空态文案。
- AC3：样张预设/文本/字号；300+ 家族虚拟滚动 DOM 行数有界且 FontFace/媒体请求仅按当前渲染窗口加载
  （不整批加载/重载）；延迟 API 乱序响应不落地；延迟 FontFace 回包不串台；离页 document.fonts 无残留。
- AC4：详情浮层 GW-UI-FW-01（data-floating-surface）、多字重样张、可变轴滑杆、文字系统字段、
  无值「未标注」、TTC 集合字体默认字面标注；点击列表行与键盘 Enter 打开详情。
- AC5：724/900/1440/1920 × 深/浅主题无横向溢出、对比度可读、240px 机架中栏契约保持。
"""

from __future__ import annotations

import json
import re
import shutil
import struct
import zlib
from collections.abc import Iterable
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
from gw.fonts import service as fonts_service

pytestmark = [
    pytest.mark.browser,
    pytest.mark.skipif(
        not browser_channel_available(),
        reason="系统 Chrome 与 Playwright 自带内核均不可用；先安装其一（python -m playwright install chromium）或安装系统 Chrome",
    ),
]

ROOT = Path(__file__).resolve().parents[3]
VENDOR_FONTS = ROOT / "web" / "vendor" / "fonts"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
PAGE_URL = "http://testserver/static/asset-manager.html?embedded=1"
VAULT_PAGE_URL = "http://testserver/static/asset-manager.html?embedded=1&vault=1"
ROW_HEIGHT = 148


# ---------------------------------------------------------------------------
# 合成字体字节（浏览器夹具：可变轴 / TTC 集合 / 降级 / 批量家族）
# ---------------------------------------------------------------------------


def _pad4(data: bytes) -> bytes:
    return data + b"\x00" * ((4 - len(data) % 4) % 4)


def _name_table(records: Iterable[tuple[int, str]]) -> bytes:
    entries: list[bytes] = []
    strings = b""
    for name_id, text in records:
        raw = text.encode("utf-16-be")
        entries.append(struct.pack(">HHHHHH", 3, 1, 0x409, name_id, len(raw), len(strings)))
        strings += raw
    header = struct.pack(">HHH", 0, len(entries), 6 + 12 * len(entries))
    return header + b"".join(entries) + strings


def _os2_table(weight: int = 400, width: int = 5, panose: tuple[int, int] = (2, 2)) -> bytes:
    data = bytearray(78)
    struct.pack_into(">H", data, 0, 4)
    struct.pack_into(">H", data, 4, weight)
    struct.pack_into(">H", data, 6, width)
    data[32] = panose[0]
    data[33] = panose[1]
    return bytes(data)


def _head_table() -> bytes:
    data = bytearray(54)
    struct.pack_into(">H", data, 18, 1000)
    return bytes(data)


def _post_table() -> bytes:
    return bytes(32)


def _fvar_table(axes: Iterable[tuple[str, float, float, float]]) -> bytes:
    axis_list = list(axes)
    header = struct.pack(">HHHHHHHH", 1, 0, 16, 2, len(axis_list), 20, 0, 0)
    body = b""
    for tag, minimum, default, maximum in axis_list:
        body += tag.encode("ascii")
        body += struct.pack(
            ">iii",
            int(round(minimum * 65536)),
            int(round(default * 65536)),
            int(round(maximum * 65536)),
        )
        body += struct.pack(">HH", 0, 0)
    return header + body


def _cmap_table(codepoints: Iterable[int]) -> bytes:
    points = sorted(set(int(value) for value in codepoints))
    groups: list[tuple[int, int]] = []
    for point in points:
        if groups and point == groups[-1][1] + 1:
            groups[-1] = (groups[-1][0], point)
        else:
            groups.append((point, point))
    sub_length = 16 + 12 * len(groups)
    sub = struct.pack(">HHIII", 12, 0, sub_length, 0, len(groups))
    for start, end in groups:
        sub += struct.pack(">III", start, end, start)
    return struct.pack(">HHHHI", 0, 1, 3, 10, 12) + sub


def _font_tables(
    family: str,
    subfamily: str = "Regular",
    *,
    weight: int = 400,
    codepoints: Iterable[int] = (0x41, 0x61, 0x4E2D),
    variable_axes: Iterable[tuple[str, float, float, float]] | None = None,
    panose: tuple[int, int] = (2, 2),
) -> dict[str, bytes]:
    records: list[tuple[int, str]] = [
        (0, f"Copyright {family}"),
        (1, family),
        (2, subfamily),
        (4, f"{family} {subfamily}"),
        (6, f"{family.replace(' ', '')}-{subfamily}"),
        (8, f"Foundry {family}"),
        (9, f"Designer {family}"),
        (13, "SIL Open Font License 1.1"),
        (14, "https://openfontlicense.org"),
    ]
    tables: dict[str, bytes] = {
        "name": _name_table(records),
        "OS/2": _os2_table(weight=weight, panose=panose),
        "head": _head_table(),
        "post": _post_table(),
        "cmap": _cmap_table(codepoints),
        "maxp": struct.pack(">I", 0x00005000) + struct.pack(">H", 1),
    }
    if variable_axes:
        tables["fvar"] = _fvar_table(variable_axes)
    return tables


def _build_sfnt(
    tables: dict[str, bytes],
    flavor: bytes = b"\x00\x01\x00\x00",
    base_offset: int = 0,
) -> bytes:
    tags = sorted(tables)
    header_len = 12 + 16 * len(tags)
    directory = b""
    body = b""
    for tag in tags:
        data = tables[tag]
        offset = base_offset + header_len + len(body)
        directory += struct.pack(">4sIII", tag.encode("ascii"), 0, offset, len(data))
        body += _pad4(data)
    return flavor + struct.pack(">HHHH", len(tags), 0, 0, 0) + directory + body


def _build_ttc(faces: list[dict[str, bytes]], flavor: bytes = b"\x00\x01\x00\x00") -> bytes:
    count = len(faces)
    header_len = 12 + 4 * count
    offsets: list[int] = []
    blobs: list[bytes] = []
    cursor = header_len
    for tables in faces:
        blob = _build_sfnt(tables, flavor=flavor, base_offset=cursor)
        offsets.append(cursor)
        blobs.append(blob)
        cursor += len(blob)
    header = b"ttcf" + struct.pack(">HHI", 1, 0, count)
    header += b"".join(struct.pack(">I", offset) for offset in offsets)
    return header + b"".join(blobs)


# ---------------------------------------------------------------------------
# 运行环境与字体夹具
# ---------------------------------------------------------------------------


def _runtime(tmp_path: Path, monkeypatch: Any) -> dict[str, Path]:
    data = tmp_path / "data"
    roots = tmp_path / "roots"
    data.mkdir()
    roots.mkdir()
    index_dir = tmp_path / "font-indexes"
    index_dir.mkdir()
    # QIN-708：浏览器夹具注入空在线索引，保持纯本地 6/7 计数与筛选证据不变。
    (index_dir / "sources.json").write_text(
        json.dumps({"schema": 1, "version": "fixture", "indexes": []}, ensure_ascii=False),
        encoding="utf-8",
    )
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(data))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "video"))
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(roots))
    monkeypatch.setenv("GW_DISABLE_AGENT_INTEGRATION", "1")
    monkeypatch.setenv("GW_FONT_INDEX_DIR", str(index_dir))
    return {"data": data, "roots": roots, "indexes": index_dir}


def _register_asset(asset_id: str, source: Path, kind: str) -> dict[str, Any]:
    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    return {
        "id": asset_id,
        "asset_id": asset_id,
        "name": source.name,
        "kind": kind,
        "display_path": str(source),
        "root_id": root_id,
        "storage_root_id": root_id,
        "canonical_relpath": canonical,
        "size_bytes": int(info.st_size),
        "scan_version": {
            "size_bytes": int(info.st_size),
            "mtime_ns": int(info.st_mtime_ns),
            "ino": int(getattr(info, "st_ino", 0) or 0),
            "dev": int(getattr(info, "st_dev", 0) or 0),
        },
        "version": 1,
        "created_at": "2026-12-01T00:00:00Z",
        "updated_at": "2026-12-02T00:00:00Z",
        "hidden": False,
        "archived": False,
        "is_remote": False,
        "metadata": {},
        "tags": [],
        "relations": [],
    }


def _write_and_register(runtime: dict[str, Path], entries: list[dict[str, Any]]) -> None:
    roots = runtime["roots"]
    assets: dict[str, Any] = {}
    for entry in entries:
        target = roots / entry["filename"]
        if "source" in entry:
            shutil.copyfile(entry["source"], target)
        else:
            target.write_bytes(entry["content"])
        assets[entry["id"]] = _register_asset(entry["id"], target, entry.get("kind", "font"))
    raw = asset_repo._blank()
    raw["assets"] = assets
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None
    fonts_service.reset_cache()


def _real_otf_entries() -> list[dict[str, Any]]:
    return [
        {
            "id": "ast_font_normal",
            "filename": "SourceHanSansCN-Normal.otf",
            "source": VENDOR_FONTS / "SourceHanSansCN-Normal.otf",
        },
        {
            "id": "ast_font_bold",
            "filename": "SourceHanSansCN-Bold.otf",
            "source": VENDOR_FONTS / "SourceHanSansCN-Bold.otf",
        },
    ]


def _tiny_png() -> bytes:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
        )

    header = struct.pack(">IIBBBBB", 1, 1, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(b"\x00\xff\x00\x00"))
        + chunk(b"IEND", b"")
    )


def _seed_dataset(runtime: dict[str, Path], *, bulk: int = 0, with_image: bool = False) -> None:
    """标准夹具：6 个家族 / 7 个字面（白名单 OTF 双字重 + 合成衬线/可变/TTC/降级）。"""
    entries: list[dict[str, Any]] = list(_real_otf_entries())
    entries.extend(
        [
            {
                "id": "ast_serif_regular",
                "filename": "serif-test.otf",
                "content": _build_sfnt(
                    _font_tables("Serif Test", "Regular", codepoints=(0x41, 0x0410), panose=(2, 3)),
                    flavor=b"OTTO",
                ),
            },
            {
                "id": "ast_variable",
                "filename": "variable-sans.ttf",
                "content": _build_sfnt(
                    _font_tables(
                        "Variable Sans",
                        "Regular",
                        codepoints=(0x41,),
                        variable_axes=[("wght", 100.0, 400.0, 900.0)],
                    )
                ),
            },
            {
                "id": "ast_collection",
                "filename": "collection-pair.ttc",
                "content": _build_ttc(
                    [
                        _font_tables("Alpha One", "Regular", panose=(2, 11)),
                        _font_tables("Beta Two", "Bold", weight=700, panose=(2, 11)),
                    ]
                ),
            },
            {
                "id": "ast_broken",
                "filename": "broken-font.woff2",
                "content": b"wOF2" + b"\x00" * 60,
            },
        ]
    )
    for index in range(bulk):
        name = f"Bulk Family {index:04d}"
        entries.append(
            {
                "id": f"ast_bulk_{index:04d}",
                "filename": f"bulk-{index:04d}.ttf",
                "content": _build_sfnt(_font_tables(name, "Regular", codepoints=(0x41,))),
            }
        )
    if with_image:
        entries.append(
            {
                "id": "ast_img_sample",
                "filename": "qin707-sample.png",
                "content": _tiny_png(),
                "kind": "image",
            }
        )
    _write_and_register(runtime, entries)


# ---------------------------------------------------------------------------
# 浏览器驱动辅助
# ---------------------------------------------------------------------------


def _serve_frontend_entry(client: TestClient, route: Any) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    headers = {
        "authorization": AUTH["Authorization"],
        "x-user-role": AUTH["X-User-Role"],
    }
    for name in ("accept", "content-type", "if-none-match", "cookie", "range"):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        route.request.method,
        request_path,
        headers=headers,
        content=route.request.post_data,
    )
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in (
        "accept-ranges",
        "cache-control",
        "content-length",
        "content-range",
        "etag",
        "last-modified",
        "location",
        "vary",
    ):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    route.fulfill(status=response.status_code, body=response.content, headers=response_headers)


@pytest.fixture(scope="module")
def browser():
    try:
        from playwright import sync_api as browser_api
    except ImportError as exc:  # pragma: no cover - 环境缺失时跳过
        pytest.skip(f"Playwright 不可用，真实浏览器证据未取得：{exc}")
    with open_playwright(browser_api) as playwright:
        try:
            instance = launch_chromium(playwright)
        except Exception as exc:  # pragma: no cover - 内核缺失时跳过
            pytest.skip(f"系统 Chrome 与自带内核均不可启动，真实浏览器证据未取得：{exc}")
        try:
            yield instance
        finally:
            instance.close()


def _open_page(
    browser: Any,
    client: TestClient,
    url: str,
    *,
    init_script: str | None = None,
    viewport: dict[str, int] | None = None,
) -> Any:
    page = browser.new_page(viewport=viewport or {"width": 1440, "height": 900})
    if init_script:
        page.add_init_script(init_script)
    page.route("**/*", lambda route: _serve_frontend_entry(client, route))
    page.goto(url, wait_until="domcontentloaded")
    return page


def _wait_registry_ready(page: Any) -> None:
    page.wait_for_function(
        """() => {
            const card = document.querySelector('[data-registry-stat="font"]');
            const skeleton = document.getElementById('assetManagerBootSkeleton');
            return Boolean(card) && (!skeleton || skeleton.hidden || getComputedStyle(skeleton).display === 'none');
        }""",
        timeout=30_000,
    )


def _enter_fonts(page: Any) -> None:
    selector = '[data-registry-stat="font"]'
    page.wait_for_selector(selector, state="visible", timeout=20_000)
    try:
        page.locator(selector).first.click(timeout=5_000)
    except Exception:  # noqa: BLE001 - 资产总览重绘会让统计卡节点 detach
        _settle_frames(page)
        page.evaluate("""() => document.querySelector('[data-registry-stat="font"]')?.click()""")
    page.wait_for_function("() => Boolean(document.querySelector('[data-fonts-workspace]'))", timeout=20_000)


def _wait_fonts_ready(page: Any, total: int, timeout: int = 30_000) -> None:
    page.wait_for_function(
        """expected => {
            const footerTotal = document.querySelector('[data-fonts-total]');
            if (!footerTotal) return false;
            if (footerTotal.dataset.fontsTotal !== String(expected)) return false;
            if (expected > 0) return document.querySelectorAll('[data-fonts-family-row]').length > 0;
            return true;
        }""",
        arg=total,
        timeout=timeout,
    )


def _wait_matched(page: Any, expected: int, timeout: int = 10_000) -> None:
    page.wait_for_function(
        """expected => document.querySelector('[data-fonts-matched]')?.dataset.fontsMatched === String(expected)""",
        arg=expected,
        timeout=timeout,
    )


def _settle_frames(page: Any) -> None:
    page.evaluate(
        "() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))"
    )


def _visible_family_names(page: Any) -> list[str]:
    return page.evaluate(
        """() => [...document.querySelectorAll('[data-fonts-family-row] .asset-fonts-row-title strong')]
            .map(node => node.textContent.trim())"""
    )


def _library_request_count(page: Any) -> int:
    return page.evaluate(
        """() => performance.getEntriesByType('resource')
            .filter(entry => /\\/api\\/fonts\\/library(\\?|$)/.test(entry.name)).length"""
    )


def _catalog_request_count(page: Any) -> int:
    return page.evaluate(
        """() => performance.getEntriesByType('resource')
            .filter(entry => /\\/api\\/fonts\\/catalog(\\?|$)/.test(entry.name)).length"""
    )


def _font_media_request_count(page: Any) -> int:
    return page.evaluate(
        """() => performance.getEntriesByType('resource')
            .filter(entry => /\\/api\\/(?:fonts\\/cache|asset-registry\\/assets\\/[^/]+\\/media)(\\?|$)/.test(entry.name)).length"""
    )


def _wait_font_media_quiet(page: Any, idle_ms: int = 600, timeout_ms: int = 15_000) -> None:
    """等待后台字面请求静默。

    QIN-709 起预览队列并发上限为 2，窗口内的字面会分批完成；测量「开关不得触发新请求」
    前必须先等队列排空，否则会把上一批仍在途的请求算进本次操作的增量。
    """
    stable = 0
    last = -1
    elapsed = 0
    while elapsed < timeout_ms:
        current = _font_media_request_count(page)
        if current == last:
            stable += 200
            if stable >= idle_ms:
                return
        else:
            stable = 0
            last = current
        page.wait_for_timeout(200)
        elapsed += 200


def _storage_snapshot(page: Any) -> dict[str, dict[str, str]]:
    return page.evaluate(
        """() => {
            const dump = store => {
                const result = {};
                for (let index = 0; index < store.length; index += 1) {
                    const key = store.key(index);
                    result[key] = store.getItem(key);
                }
                return result;
            };
            return {local: dump(window.localStorage), session: dump(window.sessionStorage)};
        }"""
    )


_REGISTRY_SNAPSHOT_STORAGE_KEY = "gw_asset_registry_snapshot_v1"


def _normalize_storage_snapshot_for_switch(
    snapshot: dict[str, dict[str, str]],
) -> dict[str, dict[str, str]]:
    """归一化资产库后台快照的 savedAt 时间戳，保留其余全部键与业务字段严格校验。

    asset-manager.js 的全局 click 监听会在点击后 250ms 触发 saveRegistryBrowseSession()，
    刷新 sessionStorage["gw_asset_registry_snapshot_v1"].savedAt；该时间戳与系统字体开关无关。
    """
    local_copy = dict(snapshot.get("local") or {})
    session_copy = dict(snapshot.get("session") or {})
    raw_registry_snapshot = session_copy.get(_REGISTRY_SNAPSHOT_STORAGE_KEY)
    if isinstance(raw_registry_snapshot, str):
        try:
            parsed = json.loads(raw_registry_snapshot)
        except json.JSONDecodeError:
            parsed = None
        if (
            isinstance(parsed, dict)
            and "savedAt" in parsed
            and isinstance(parsed["savedAt"], (int, float))
            and not isinstance(parsed["savedAt"], bool)
        ):
            normalized = dict(parsed)
            normalized["savedAt"] = "<normalized>"
            session_copy[_REGISTRY_SNAPSHOT_STORAGE_KEY] = json.dumps(
                normalized, sort_keys=True, ensure_ascii=False
            )
    return {"local": local_copy, "session": session_copy}


def _parse_rgb(value: str) -> tuple[int, int, int]:
    match = re.search(r"rgba?\((\d+),\s*(\d+),\s*(\d+)", value or "")
    assert match, f"无法解析颜色：{value!r}"
    return int(match.group(1)), int(match.group(2)), int(match.group(3))


def _contrast_ratio(foreground: str, background: str) -> float:
    def channel(value: int) -> float:
        scaled = value / 255.0
        return scaled / 12.92 if scaled <= 0.03928 else ((scaled + 0.055) / 1.055) ** 2.4

    def luminance(rgb: tuple[int, int, int]) -> float:
        return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])

    first, second = luminance(_parse_rgb(foreground)), luminance(_parse_rgb(background))
    high, low = max(first, second), min(first, second)
    return (high + 0.05) / (low + 0.05)


def _wait_window_faces_ready(page: Any, timeout: int = 30_000) -> None:
    page.wait_for_function(
        """() => {
            const nodes = [...document.querySelectorAll('[data-fonts-family-row] [data-fonts-face-key]')]
                .filter(node => node.dataset.fontsFaceKey);
            return nodes.length > 0
                && nodes.every(node => ['ready', 'error'].includes(node.dataset.fontsFaceState));
        }""",
        timeout=timeout,
    )


# ---------------------------------------------------------------------------
# AC1：入口 / 顶部双页签 / 树高亮 / 刷新恢复 / 嵌入态顶栏 / 13 卡护栏
# ---------------------------------------------------------------------------


def test_fonts_workspace_entry_tree_state_and_embedded_topbar(
    tmp_path: Path, monkeypatch: Any, browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _seed_dataset(runtime, with_image=True)
    with TestClient(create_app(), backend_options={}) as client:
        _run_entry_scenario(browser, client)


def _run_entry_scenario(browser: Any, client: TestClient) -> None:
    page = _open_page(browser, client, PAGE_URL)
    try:
        _wait_registry_ready(page)
        page.wait_for_function(
            """() => document.querySelector('[data-registry-stat="font"] strong')?.textContent.trim() === '6'
                && document.querySelector('[data-registry-stat=""] strong')?.textContent.trim() === '7'""",
            timeout=20_000,
        )
        initial = page.evaluate(
            """() => {
                const fontCard = document.querySelector('[data-registry-stat="font"]');
                const totalCard = document.querySelector('[data-registry-stat=""]');
                const treeNode = document.querySelector('[data-asset-tree-node="system:fonts"]');
                return {
                    fontsScriptLoaded: performance.getEntriesByType('resource')
                        .some(entry => /\\/asset-manager\\/fonts\\.js(\\?|$)/.test(entry.name)),
                    hasFontsWorkspace: Boolean(document.querySelector('[data-fonts-workspace]')),
                    statCards: document.querySelectorAll('.registry-stat-card').length,
                    fontCardText: fontCard ? fontCard.textContent.replace(/\\s+/g, ' ').trim() : '',
                    totalCardText: totalCard ? totalCard.textContent.replace(/\\s+/g, ' ').trim() : '',
                    treeNodeText: treeNode ? treeNode.textContent.replace(/\\s+/g, ' ').trim() : '',
                    selectedTreeKeys: [...document.querySelectorAll('.asset-tree-node.is-selected')]
                        .map(node => node.dataset.assetTreeNodeKey),
                    bridgeSelectedKey: window.GWAssetTreeBridge?.snapshot?.().selected_key ?? null,
                    savedEntry: sessionStorage.getItem('gw.asset.tree.state'),
                };
            }"""
        )
        assert initial["fontsScriptLoaded"] is False, "首屏未进入字体库前不得加载 fonts.js"
        assert initial["hasFontsWorkspace"] is False
        assert initial["statCards"] == 13, f"qin-694 13 卡护栏被破坏：{initial['statCards']}"
        assert initial["fontCardText"] and "字体" in initial["fontCardText"]
        assert initial["totalCardText"] and "资产总量" in initial["totalCardText"]
        assert "字体库" in initial["treeNodeText"], f"左树缺少字体库系统节点：{initial['treeNodeText']!r}"
        assert "system:fonts" not in initial["selectedTreeKeys"]
        assert initial["bridgeSelectedKey"] == "registry"

        # 1) 左树系统节点 system:fonts 进入独立工作区
        page.locator('[data-asset-tree-node="system:fonts"]').click()
        _wait_fonts_ready(page, 6)
        tree_entry = page.evaluate(
            """() => ({
                rootClass: document.getElementById('assetManagerRoot')?.className || '',
                tabActive: document.querySelector('#assetBoardTabs [data-tab="fonts"]')?.getAttribute('aria-selected'),
                selectedTreeKeys: [...document.querySelectorAll('.asset-tree-node.is-selected')]
                    .map(node => node.dataset.assetTreeNodeKey),
                bridgeSelectedKey: window.GWAssetTreeBridge?.snapshot?.().selected_key ?? null,
                savedEntry: sessionStorage.getItem('gw.asset.tree.state'),
                fontsScriptLoaded: performance.getEntriesByType('resource')
                    .some(entry => /\\/asset-manager\\/fonts\\.js(\\?|$)/.test(entry.name)),
                rows: document.querySelectorAll('[data-fonts-family-row]').length,
                headings: [...document.querySelectorAll('[data-fonts-filter-sections] h4')].map(node => node.textContent.trim()),
                treePanel: Boolean(document.querySelector('.asset-tree-panel')),
            })"""
        )
        assert "asset-manager-root-fonts" in tree_entry["rootClass"]
        assert "asset-manager-root-rack" in tree_entry["rootClass"]
        assert tree_entry["tabActive"] == "true"
        assert tree_entry["selectedTreeKeys"] == ["system:fonts"], tree_entry["selectedTreeKeys"]
        assert tree_entry["bridgeSelectedKey"] == "system:fonts"
        assert tree_entry["fontsScriptLoaded"] is True, "进入字体库后应延迟加载 fonts.js"
        assert tree_entry["rows"] == 6
        assert tree_entry["headings"] == ["分类", "语言", "文字", "来源", "显示", "系统字体"]
        assert tree_entry["treePanel"] is True, "字体工作区必须保留共享左树面板"

        # 2) 回到资产总览：不残留 registry 分类筛选，计数与占比不变
        page.locator('#assetBoardTabs [data-tab="registry"]').click()
        page.wait_for_function(
            """() => Boolean(document.querySelector('[data-registry-card="ast_img_sample"]'))""",
            timeout=20_000,
        )
        registry_after = page.evaluate(
            """() => ({
                hasFontsWorkspace: Boolean(document.querySelector('[data-fonts-workspace]')),
                cards: [...document.querySelectorAll('[data-registry-card]')].map(card => card.dataset.registryCard),
                statCards: document.querySelectorAll('.registry-stat-card').length,
                fontCardText: document.querySelector('[data-registry-stat="font"]')?.textContent.replace(/\\s+/g, ' ').trim(),
                totalCardText: document.querySelector('[data-registry-stat=""]')?.textContent.replace(/\\s+/g, ' ').trim(),
                listRequests: performance.getEntriesByType('resource')
                    .map(entry => entry.name)
                    .filter(name => /\\/api\\/asset-registry\\/assets\\?/.test(name)),
            })"""
        )
        assert registry_after["hasFontsWorkspace"] is False
        assert "ast_img_sample" in registry_after["cards"], (
            f"进入字体库不得给 registry 施加 category=font 筛选：{registry_after['cards']}"
        )
        assert all("category=font" not in url for url in registry_after["listRequests"]), (
            f"字体库入口不得改写 registry 列表筛选：{registry_after['listRequests']}"
        )
        assert registry_after["statCards"] == 13
        assert registry_after["fontCardText"] == initial["fontCardText"], "字体统计卡计数/占比不得变化"
        assert registry_after["totalCardText"] == initial["totalCardText"], "资产总量计数不得变化"

        # 3) 顶栏「字体」统计卡进入：左树高亮、入口键、sessionStorage 落盘
        page.locator('[data-registry-stat="font"]').click()
        _wait_fonts_ready(page, 6)
        card_entry = page.evaluate(
            """() => ({
                selectedTreeKeys: [...document.querySelectorAll('.asset-tree-node.is-selected')]
                    .map(node => node.dataset.assetTreeNodeKey),
                bridgeSelectedKey: window.GWAssetTreeBridge?.snapshot?.().selected_key ?? null,
                savedEntry: sessionStorage.getItem('gw.asset.tree.state'),
            })"""
        )
        assert card_entry["selectedTreeKeys"] == ["system:fonts"]
        assert card_entry["bridgeSelectedKey"] == "system:fonts"
        assert card_entry["savedEntry"] and "system:fonts" in card_entry["savedEntry"]

        # 4) 刷新恢复：sessionStorage 记录 system:fonts，刷新后直接回到字体库
        page.reload(wait_until="domcontentloaded")
        _wait_fonts_ready(page, 6)
        restored = page.evaluate(
            """() => ({
                hasFontsWorkspace: Boolean(document.querySelector('[data-fonts-workspace]')),
                tabActive: document.querySelector('#assetBoardTabs [data-tab="fonts"]')?.getAttribute('aria-selected'),
                selectedTreeKeys: [...document.querySelectorAll('.asset-tree-node.is-selected')]
                    .map(node => node.dataset.assetTreeNodeKey),
                bridgeSelectedKey: window.GWAssetTreeBridge?.snapshot?.().selected_key ?? null,
                rows: document.querySelectorAll('[data-fonts-family-row]').length,
            })"""
        )
        assert restored["hasFontsWorkspace"] is True, "刷新后必须恢复字体库页签"
        assert restored["tabActive"] == "true"
        assert restored["selectedTreeKeys"] == ["system:fonts"]
        assert restored["bridgeSelectedKey"] == "system:fonts"
        assert restored["rows"] == 6

        # 5) 资产库看板页签来回切换（registry ↔ fonts 看板页签，非工作区顶部 Browse/Installed 页签）：
        #    registry ↔ fonts 均可恢复渲染
        page.locator('#assetBoardTabs [data-tab="registry"]').click()
        page.wait_for_function("() => !document.querySelector('[data-fonts-workspace]')", timeout=20_000)
        page.locator('#assetBoardTabs [data-tab="fonts"]').click()
        _wait_fonts_ready(page, 6)
        assert _visible_family_names(page) == [
            "Alpha One",
            "Beta Two",
            "broken-font",
            "Serif Test",
            "Source Han Sans CN",
            "Variable Sans",
        ]
    finally:
        page.close()

    # 6) 嵌入态（vault=1）：异步副标题「字体库 · 6 个家族」，不出现第二排顶栏
    vault = _open_page(browser, client, VAULT_PAGE_URL)
    try:
        _wait_registry_ready(vault)
        before = vault.evaluate(
            """() => ({
                embedded: document.documentElement.classList.contains('vault-shell-embedded'),
                topbars: document.querySelectorAll('[data-asset-view-topbar]').length,
                tree: Boolean(document.querySelector('.asset-tree-panel')),
            })"""
        )
        assert before["embedded"] is True
        assert before["topbars"] == 2, f"vault 顶栏固定为总览+工具栏两节点：{before}"
        assert before["tree"] is False, "vault 嵌入态由外壳承载导航，不得重复渲染左树"

        vault.locator('[data-registry-stat="font"]').click()
        _wait_fonts_ready(vault, 6)
        vault.wait_for_function(
            """() => document.querySelector('.content-heading span')?.textContent === '字体库 · 6 个家族'""",
            timeout=20_000,
        )
        _settle_frames(vault)
        after = vault.evaluate(
            """() => {
                const fontCard = document.querySelector('[data-registry-stat="font"]');
                return {
                    topbars: document.querySelectorAll('[data-asset-view-topbar]').length,
                    headingCount: document.querySelectorAll('.content-heading').length,
                    headingSpan: document.querySelector('.content-heading span')?.textContent ?? '',
                    rows: document.querySelectorAll('[data-fonts-family-row]').length,
                    fontCardActive: Boolean(fontCard && fontCard.classList.contains('active')),
                    fontCardPressed: fontCard?.getAttribute('aria-pressed'),
                    bridgeSelectedKey: window.GWAssetTreeBridge?.snapshot?.().selected_key ?? null,
                };
            }"""
        )
        assert after["topbars"] == 2, f"异步副标题更新不得重复插入顶栏：{after['topbars']}"
        assert after["headingCount"] == 1
        assert after["headingSpan"] == "字体库 · 6 个家族", after["headingSpan"]
        assert after["rows"] == 6
        assert after["fontCardActive"] is True and after["fontCardPressed"] == "true"
        assert after["bridgeSelectedKey"] == "system:fonts"
    finally:
        vault.close()


# ---------------------------------------------------------------------------
# AC1：工作区顶部 Browse/Installed 双页签 + 顶部搜索框 + 与左侧 Show 筛选镜像
# ---------------------------------------------------------------------------


_UNINSTALLED_FAMILY_SCRIPT = """
(() => {
    const realFetch = window.fetch.bind(window);
    window.__qin708KnownFamilies = [];
    const rewrite = (url, payload) => {
        if (url.includes('/api/fonts/catalog')) {
            if (Array.isArray(payload.families) && payload.families.length) {
                window.__qin708KnownFamilies = payload.families.map(family => Object.assign({}, family));
            }
            payload.families = (payload.families || []).map(family =>
                family && family.family_name === 'Serif Test' ? Object.assign({}, family, {installed: false}) : family
            );
            if (typeof payload.installed_total === 'number' && payload.installed_total > 0) {
                payload.installed_total -= 1;
            }
            if (url.includes('show=not-installed')) {
                const serif = (window.__qin708KnownFamilies || []).find(family => family.family_name === 'Serif Test');
                if (serif) {
                    payload.families = [Object.assign({}, serif, {installed: false})];
                    payload.total = 1;
                    payload.face_total = (serif.faces || []).length;
                }
            }
            return payload;
        }
        if (url.includes('/api/fonts/library')) {
            const removed = (payload.families || []).filter(family => family && family.family_name === 'Serif Test');
            payload.families = (payload.families || []).filter(family => !(family && family.family_name === 'Serif Test'));
            payload.total = Math.max(0, Number(payload.total || 0) - removed.length);
            payload.face_total = Math.max(
                0,
                Number(payload.face_total || 0) - removed.reduce((count, family) => count + (family.faces || []).length, 0),
            );
            return payload;
        }
        return payload;
    };
    window.fetch = async (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const response = await realFetch(input, init);
        if (!url.includes('/api/fonts/catalog') && !url.includes('/api/fonts/library')) return response;
        const payload = rewrite(url, await response.clone().json());
        return new Response(JSON.stringify(payload), {
            status: 200,
            headers: {'Content-Type': 'application/json'},
        });
    };
})();
"""


def test_fonts_top_browse_installed_tabs_and_search(
    tmp_path: Path, monkeypatch: Any, browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _seed_dataset(runtime)
    with TestClient(create_app(), backend_options={}) as client:
        _run_top_tabs_scenario(browser, client)


def _run_top_tabs_scenario(browser: Any, client: TestClient) -> None:
    page = _open_page(browser, client, PAGE_URL, init_script=_UNINSTALLED_FAMILY_SCRIPT)
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 6)
        _wait_matched(page, 6)

        initial = page.evaluate(
            """() => ({
                topbar: Boolean(document.querySelector('[data-fonts-topbar]')),
                searchInTopbar: Boolean(document.querySelector('[data-fonts-topbar] [data-fonts-search]')),
                browseSelected: document.querySelector('[data-fonts-tab="browse"]')?.getAttribute('aria-selected'),
                installedSelected: document.querySelector('[data-fonts-tab="installed"]')?.getAttribute('aria-selected'),
                browseText: document.querySelector('[data-fonts-tab="browse"]')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
                installedText: document.querySelector('[data-fonts-tab="installed"]')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
                browseCount: document.querySelector('[data-fonts-tab-count="browse"]')?.textContent,
                installedCount: document.querySelector('[data-fonts-tab-count="installed"]')?.textContent,
                rows: document.querySelectorAll('[data-fonts-family-row]').length,
            })"""
        )
        assert initial["topbar"] is True, "工作区顶部必须存在页签/搜索栏"
        assert initial["searchInTopbar"] is True, "按家族名称实时搜索框必须位于工作区顶部"
        assert "全部字库" in initial["browseText"] and "Browse" in initial["browseText"], initial["browseText"]
        assert "已安装" in initial["installedText"] and "Installed" in initial["installedText"], initial["installedText"]
        assert initial["browseSelected"] == "true"
        assert initial["installedSelected"] == "false"
        assert initial["browseCount"] == "6", initial
        assert initial["installedCount"] == "5", initial
        assert initial["rows"] == 6

        # 顶部「已安装（Installed）」页签：仅 5 个已安装家族，左侧显示筛选同步 installed
        page.locator('[data-fonts-tab="installed"]').click()
        _wait_matched(page, 5)
        installed_state = page.evaluate(
            """() => ({
                browseSelected: document.querySelector('[data-fonts-tab="browse"]')?.getAttribute('aria-selected'),
                installedSelected: document.querySelector('[data-fonts-tab="installed"]')?.getAttribute('aria-selected'),
                showInstalled: document.querySelector('[data-fonts-filter-show="installed"]')?.getAttribute('aria-pressed'),
                names: [...document.querySelectorAll('.asset-fonts-row-title strong')].map(node => node.textContent.trim()),
                scrollTop: document.querySelector('[data-fonts-stage-scroll]').scrollTop,
                matched: document.querySelector('[data-fonts-matched]')?.dataset.fontsMatched,
            })"""
        )
        assert installed_state["installedSelected"] == "true"
        assert installed_state["browseSelected"] == "false"
        assert installed_state["showInstalled"] == "true"
        assert installed_state["matched"] == "5"
        assert "Serif Test" not in installed_state["names"]
        assert len(installed_state["names"]) == 5
        assert installed_state["scrollTop"] == 0

        # 顶部「全部字库（Browse）」页签：恢复 6 个家族，显示筛选回到 all
        page.locator('[data-fonts-tab="browse"]').click()
        _wait_matched(page, 6)
        browse_state = page.evaluate(
            """() => ({
                browseSelected: document.querySelector('[data-fonts-tab="browse"]')?.getAttribute('aria-selected'),
                installedSelected: document.querySelector('[data-fonts-tab="installed"]')?.getAttribute('aria-selected'),
                showAll: document.querySelector('[data-fonts-filter-show="all"]')?.getAttribute('aria-pressed'),
                names: [...document.querySelectorAll('.asset-fonts-row-title strong')].map(node => node.textContent.trim()),
                scrollTop: document.querySelector('[data-fonts-stage-scroll]').scrollTop,
            })"""
        )
        assert browse_state["browseSelected"] == "true"
        assert browse_state["installedSelected"] == "false"
        assert browse_state["showAll"] == "true"
        assert "Serif Test" in browse_state["names"]
        assert len(browse_state["names"]) == 6
        assert browse_state["scrollTop"] == 0

        # 左侧「显示」筛选与顶部页签双向镜像：installed → Installed；not-installed → Browse 范围
        page.locator('[data-fonts-filter-show="installed"]').click()
        _wait_matched(page, 5)
        assert page.locator('[data-fonts-tab="installed"]').get_attribute("aria-selected") == "true"
        assert page.locator('[data-fonts-tab="browse"]').get_attribute("aria-selected") == "false"
        page.locator('[data-fonts-filter-show="not-installed"]').click()
        _wait_matched(page, 1)
        assert _visible_family_names(page) == ["Serif Test"]
        assert page.locator('[data-fonts-tab="browse"]').get_attribute("aria-selected") == "true"
        assert page.locator('[data-fonts-tab="installed"]').get_attribute("aria-selected") == "false"
        page.locator('[data-fonts-filter-show="all"]').click()
        _wait_matched(page, 6)

        # 顶部搜索框：按家族名称实时搜索，清空后恢复且不重新请求字体库
        page.fill('[data-fonts-search]', "Serif Test")
        _wait_matched(page, 1)
        assert _visible_family_names(page) == ["Serif Test"]
        page.locator('[data-fonts-filter-clear]').click()
        _wait_matched(page, 6)
        assert page.locator('[data-fonts-search]').input_value() == ""
        assert _library_request_count(page) == 1, "页签/搜索切换不得重新请求字体库 API"
    finally:
        page.close()


# ---------------------------------------------------------------------------
# AC2：筛选 / 双名检索 / 只读系统字体开关 / 未安装空态
# ---------------------------------------------------------------------------


def test_fonts_filters_search_language_and_readonly_switch(
    tmp_path: Path, monkeypatch: Any, browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _seed_dataset(runtime)
    with TestClient(create_app(), backend_options={}) as client:
        _run_filters_scenario(browser, client)


def _run_filters_scenario(browser: Any, client: TestClient) -> None:
    page = _open_page(browser, client, PAGE_URL)
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 6)
        _wait_matched(page, 6)
        catalog_calls = [_catalog_request_count(page)]

        def _expect_catalog_request(label: str) -> None:
            current = _catalog_request_count(page)
            assert current == catalog_calls[0] + 1, (
                f"{label} 应恰好新增 1 次 /api/fonts/catalog 请求：{catalog_calls[0]} → {current}"
            )
            catalog_calls[0] = current

        # 语言 facet 双名标签（code / 中文名 / 英文名）
        language_chip = page.locator('[data-fonts-filter-language="zh"]')
        assert language_chip.get_attribute("data-fonts-language-code") == "zh"
        assert language_chip.get_attribute("data-fonts-language-zh") == "中文（未细分）"
        assert language_chip.get_attribute("data-fonts-language-en") == "Chinese (undetermined)"
        chip_text = language_chip.inner_text()
        assert "中文" in chip_text and "Chinese" in chip_text, chip_text

        # 语言筛选：zh → 3 个家族（Source Han Sans CN / Alpha One / Beta Two）
        language_chip.click()
        _wait_matched(page, 3)
        _expect_catalog_request("语言筛选")
        assert set(_visible_family_names(page)) == {"Source Han Sans CN", "Alpha One", "Beta Two"}
        assert page.locator('[data-fonts-filter-language="zh"]').get_attribute("aria-pressed") == "true"
        page.locator('[data-fonts-filter-language="zh"]').click()
        _wait_matched(page, 6)
        _expect_catalog_request("取消语言筛选")

        # 分类筛选：serif → 仅 Serif Test；显式「全部」chip 恢复全部
        page.locator('[data-fonts-filter-category="serif"]').click()
        _wait_matched(page, 1)
        _expect_catalog_request("分类筛选")
        assert _visible_family_names(page) == ["Serif Test"]
        all_category = page.locator('[data-fonts-filter-category=""]')
        assert all_category.count() == 1, "分类筛选必须提供显式「全部」入口"
        assert "全部" in all_category.inner_text()
        assert all_category.get_attribute("aria-pressed") == "false"
        all_category.click()
        _wait_matched(page, 6)
        _expect_catalog_request("恢复全部分类")
        assert all_category.get_attribute("aria-pressed") == "true"

        # 文字筛选：cyrillic → Source Han Sans CN / Serif Test
        page.locator('[data-fonts-filter-script="cyrillic"]').click()
        _wait_matched(page, 2)
        _expect_catalog_request("文字筛选")
        assert set(_visible_family_names(page)) == {"Source Han Sans CN", "Serif Test"}
        page.locator('[data-fonts-filter-script="cyrillic"]').click()
        _wait_matched(page, 6)
        _expect_catalog_request("取消文字筛选")

        # 来源筛选：local → 全部 6 个（在线来源计数为 0）
        page.locator('[data-fonts-filter-source="local"]').click()
        _wait_matched(page, 6)
        _expect_catalog_request("来源筛选")
        assert page.locator('[data-fonts-filter-source="local"]').get_attribute("aria-pressed") == "true"
        page.locator('[data-fonts-filter-source="local"]').click()
        _wait_matched(page, 6)
        _expect_catalog_request("取消来源筛选")

        # 语言双名检索：code / 中文名 / 英文名命中同一族集合（ru / 俄文 / Russian → 2）
        search_results: dict[str, list[str]] = {}
        for needle in ("ru", "俄文", "Russian"):
            page.fill('[data-fonts-search]', needle)
            _wait_matched(page, 2)
            _expect_catalog_request(f"搜索 {needle}")
            search_results[needle] = _visible_family_names(page)
            assert set(search_results[needle]) == {"Source Han Sans CN", "Serif Test"}, (
                f"搜索 {needle!r} 应命中同一族集合：{search_results[needle]}"
            )
        assert search_results["ru"] == search_results["俄文"] == search_results["Russian"]
        clear_button = page.locator('[data-fonts-filter-clear]')
        assert clear_button.count() == 1
        clear_button.click()
        _wait_matched(page, 6)
        _expect_catalog_request("清空筛选")
        assert page.locator('[data-fonts-search]').input_value() == ""
        assert _library_request_count(page) == 0, "Browse 页签纯筛选/搜索必须走 /catalog，不得请求 /library"

        # 显示：未安装 → 空态文案；已安装 → 全部；全部 → 全部
        page.locator('[data-fonts-filter-show="not-installed"]').click()
        page.wait_for_function(
            "() => Boolean(document.querySelector('[data-fonts-not-installed-empty]'))", timeout=10_000
        )
        _expect_catalog_request("未安装筛选")
        empty_text = page.locator('[data-fonts-not-installed-empty]').inner_text()
        assert "未安装的在线字体需先获取预览或安装" in empty_text
        assert "切换「全部字体」可浏览在线字库索引" in empty_text
        assert page.locator('[data-fonts-family-row]').count() == 0
        assert page.locator('[data-fonts-matched]').get_attribute("data-fonts-matched") == "0"
        page.locator('[data-fonts-filter-show="installed"]').click()
        _wait_matched(page, 6)
        assert _library_request_count(page) == 1, "已安装筛选进入 Installed 页签应请求一次 /library"
        assert page.locator('[data-fonts-family-row]').count() == 6
        page.locator('[data-fonts-filter-show="all"]').click()
        _wait_matched(page, 6)
        _expect_catalog_request("全部筛选")

        # 同签名重复点击（分类「全部」已是当前值）不得产生冗余请求
        same_before = _catalog_request_count(page)
        page.locator('[data-fonts-filter-category=""]').click()
        _settle_frames(page)
        assert _catalog_request_count(page) == same_before, "同签名重复操作不得重复请求 /catalog"

        # 系统字体开关：默认关闭且可写，仅写 /api/fonts/settings，无字体文件请求、无本地存储
        switch = page.locator('[data-fonts-system-fonts]')
        assert switch.get_attribute("role") == "switch"
        assert switch.get_attribute("aria-checked") == "false"
        assert switch.get_attribute("aria-disabled") is None
        assert "仅本工作区可用" in switch.inner_text()
        assert "仅本工作区可用" in (switch.get_attribute("title") or "")
        # 先等预览队列与前序点击触发的延迟快照静默，再采样基线，避免把无关在途写入计入开关增量。
        _wait_font_media_quiet(page)
        storage_before = _normalize_storage_snapshot_for_switch(_storage_snapshot(page))
        catalog_before = _catalog_request_count(page)
        library_before = _library_request_count(page)
        media_before = _font_media_request_count(page)
        page.evaluate(
            """() => {
                window.__qin708SettingsWrites = 0;
                const realFetch = window.fetch.bind(window);
                window.fetch = (input, init) => {
                    const url = typeof input === 'string' ? input : (input && input.url) || '';
                    const method = String(init?.method || 'GET').toUpperCase();
                    if (url.includes('/api/fonts/settings') && method === 'PUT') window.__qin708SettingsWrites += 1;
                    return realFetch(input, init);
                };
            }"""
        )
        switch.click(force=True)
        page.wait_for_function(
            "() => document.querySelector('[data-fonts-system-fonts]').getAttribute('aria-checked') === 'true'",
            timeout=10_000,
        )
        page.wait_for_function("() => window.__qin708SettingsWrites >= 1", timeout=10_000)
        assert page.evaluate("() => window.__qin708SettingsWrites") == 1
        assert _catalog_request_count(page) == catalog_before, "系统开关不得重取字库索引"
        assert _library_request_count(page) == library_before, "系统开关不得请求本地字库接口"
        assert _font_media_request_count(page) == media_before, "系统开关不得触发字体文件请求"
        assert (
            _normalize_storage_snapshot_for_switch(_storage_snapshot(page)) == storage_before
        ), "系统开关不得写入本地存储"
        page.locator('[data-fonts-system-fonts]').click(force=True)
        page.wait_for_function(
            "() => document.querySelector('[data-fonts-system-fonts]').getAttribute('aria-checked') === 'false'",
            timeout=10_000,
        )
        page.wait_for_function("() => window.__qin708SettingsWrites >= 2", timeout=10_000)
    finally:
        page.close()


# ---------------------------------------------------------------------------
# AC3：虚拟滚动 / 样张预设 / 异步代际与离页清理
# ---------------------------------------------------------------------------


_FACE_LOAD_TRACKER_SCRIPT = """
(() => {
    window.__qin707FaceConstructed = [];
    const NativeFontFace = window.FontFace;
    window.FontFace = function(family, source, descriptors) {
        window.__qin707FaceConstructed.push({family: String(family), source: String(source)});
        return new NativeFontFace(family, source, descriptors);
    };
})();
"""


def _face_load_stats(page: Any) -> dict[str, Any]:
    return page.evaluate(
        """() => {
            const constructed = window.__qin707FaceConstructed || [];
            const toKey = name => {
                const match = /^gwfont-(.+)-(\\d+)$/.exec(String(name || ''));
                return match ? `${match[1]}#${match[2]}` : String(name || '');
            };
            const rowFaceKeys = [...document.querySelectorAll('[data-fonts-family-row] [data-fonts-face-key]')]
                .map(node => node.dataset.fontsFaceKey)
                .filter(Boolean)
                .map(key => String(key).replace(/^local:/, ''));
            const media = performance.getEntriesByType('resource')
                .filter(entry => /\\/api\\/asset-registry\\/assets\\/[^/]+\\/media(\\?|$)/.test(entry.name))
                .map(entry => entry.name);
            return {
                constructed: constructed.map(item => item.family),
                faceKeys: constructed.map(item => toKey(item.family)),
                rowFaceKeys,
                rows: document.querySelectorAll('[data-fonts-family-row]').length,
                mediaRequests: media.length,
            };
        }"""
    )


def test_fonts_virtual_scroll_and_specimen_controls(
    tmp_path: Path, monkeypatch: Any, browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _seed_dataset(runtime, bulk=320)
    with TestClient(create_app(), backend_options={}) as client:
        _run_virtual_scroll_scenario(browser, client)


def _run_virtual_scroll_scenario(browser: Any, client: TestClient) -> None:
    page = _open_page(browser, client, PAGE_URL, init_script=_FACE_LOAD_TRACKER_SCRIPT)
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 326)
        _wait_matched(page, 326)
        _wait_window_faces_ready(page)
        _settle_frames(page)
        assert _catalog_request_count(page) == 1
        assert _library_request_count(page) == 0

        window = page.evaluate(
            """() => {
                const scroll = document.querySelector('[data-fonts-stage-scroll]');
                const spacer = document.querySelector('[data-fonts-stage-spacer]');
                const rows = [...document.querySelectorAll('[data-fonts-family-row]')];
                return {
                    clientHeight: scroll.clientHeight,
                    rows: rows.length,
                    indices: rows.map(row => Number(row.dataset.fontsRowIndex)),
                    spacerHeight: spacer ? parseInt(spacer.style.height, 10) : 0,
                    scrollTop: scroll.scrollTop,
                };
            }"""
        )
        visible_rows = -(-window["clientHeight"] // ROW_HEIGHT)
        max_rendered = visible_rows + 4 * 2 + 1
        assert window["rows"] > 0
        assert window["rows"] <= max_rendered, (
            f"虚拟滚动渲染行数 {window['rows']} 超出可视行+overscan 上限 {max_rendered}"
        )
        assert window["rows"] < 326
        assert window["spacerHeight"] == 326 * ROW_HEIGHT
        assert window["indices"] == list(range(window["indices"][0], window["indices"][0] + window["rows"]))
        assert window["indices"][0] == 0

        # 【审核 B2】FontFace 仅按当前渲染窗口调度：构造数与媒体请求数与可视窗同阶，不整批加载全部家族
        initial_faces = _face_load_stats(page)
        initial_constructed = initial_faces["constructed"]
        assert len(initial_constructed) >= 1, initial_faces
        assert len(initial_constructed) <= window["rows"] + 1, (
            f"进入字体库仅渲染 {window['rows']} 行，却构造了 {len(initial_constructed)} 个 FontFace"
        )
        assert len(initial_constructed) < 40, f"不得为全部 326 个家族加载 FontFace：{len(initial_constructed)}"
        assert len(set(initial_constructed)) == len(initial_constructed), "初始窗口不得重复构造同一 FontFace"
        assert set(initial_faces["faceKeys"]).issubset(set(initial_faces["rowFaceKeys"])), initial_faces
        assert 1 <= initial_faces["mediaRequests"] <= len(initial_constructed) + 1, initial_faces

        # 滚动到第 200 行：窗口平移且 DOM 行数仍有界
        page.evaluate(
            """() => {
                const scroll = document.querySelector('[data-fonts-stage-scroll]');
                scroll.scrollTop = 148 * 200;
            }"""
        )
        page.wait_for_function(
            "() => Boolean(document.querySelector('[data-fonts-row-index=\"200\"]'))", timeout=10_000
        )
        _wait_window_faces_ready(page)
        _settle_frames(page)
        scrolled = page.evaluate(
            """() => {
                const rows = [...document.querySelectorAll('[data-fonts-family-row]')];
                const indices = rows.map(row => Number(row.dataset.fontsRowIndex));
                const rowsEl = document.querySelector('[data-fonts-stage-rows]');
                return {
                    indices,
                    transform: rowsEl ? rowsEl.style.transform : '',
                    rows: rows.length,
                    clientHeight: document.querySelector('[data-fonts-stage-scroll]').clientHeight,
                    matched: document.querySelector('[data-fonts-matched]')?.dataset.fontsMatched,
                };
            }"""
        )
        assert 200 in scrolled["indices"]
        assert 190 <= scrolled["indices"][0] <= 200, scrolled["indices"]
        assert scrolled["rows"] <= (-(-scrolled["clientHeight"] // ROW_HEIGHT)) + 4 * 2 + 1
        assert scrolled["rows"] < 326
        assert "translateY(" in scrolled["transform"]
        assert scrolled["matched"] == "326"

        # 【审核 B2】滚动后新增加载仅限新进入窗口的家族，不出现整批重载
        scrolled_faces = _face_load_stats(page)
        scrolled_constructed = scrolled_faces["constructed"]
        new_constructed = scrolled_constructed[len(initial_constructed):]
        assert len(new_constructed) >= 1, scrolled_faces
        assert len(new_constructed) <= scrolled["rows"] + 1, (
            f"滚动窗口仅 {scrolled['rows']} 行，却新构造了 {len(new_constructed)} 个 FontFace"
        )
        assert len(scrolled_constructed) <= len(initial_constructed) + scrolled["rows"] + 1
        assert len(scrolled_constructed) < 80, (
            f"滚动后累计构造 {len(scrolled_constructed)} 个 FontFace，疑似整批加载/重载"
        )
        assert len(set(scrolled_constructed)) == len(scrolled_constructed), (
            "同一 FontFace 不得因滚动被整批重新构造"
        )
        visited_keys = set(initial_faces["rowFaceKeys"]) | set(scrolled_faces["rowFaceKeys"])
        assert set(scrolled_faces["faceKeys"]).issubset(visited_keys), scrolled_faces
        assert scrolled_faces["mediaRequests"] <= len(scrolled_constructed) + 2, scrolled_faces
        assert scrolled_faces["mediaRequests"] - initial_faces["mediaRequests"] <= len(new_constructed) + 1

        # 样张预设：字母表 Alphabet
        page.locator('[data-fonts-preset="en"]').click()
        english_text = "The quick brown fox jumps over the lazy dog"
        page.wait_for_function(
            """expected => document.querySelector('[data-fonts-specimen-text]')?.value === expected""",
            arg=english_text,
            timeout=10_000,
        )
        assert page.locator('[data-fonts-preset="en"]').get_attribute("aria-pressed") == "true"
        assert page.locator('[data-fonts-preset="zh"]').get_attribute("aria-pressed") == "false"
        specimens = page.evaluate(
            """() => [...document.querySelectorAll('.asset-fonts-row-specimen')].map(node => node.textContent.trim())"""
        )
        assert specimens and all(text == english_text for text in specimens)

        # 自定义样张文本
        custom_text = "QIN707 字体样张 AaBb 123"
        page.fill('[data-fonts-specimen-text]', custom_text)
        page.wait_for_function(
            """expected => {
                const nodes = [...document.querySelectorAll('.asset-fonts-row-specimen')];
                return nodes.length > 0 && nodes.every(node => node.textContent.trim() === expected);
            }""",
            arg=custom_text,
            timeout=10_000,
        )
        # QIN-709：手输样张即切到「自定义」预设（不再是无选中态）。
        assert page.locator('[data-fonts-preset][aria-pressed="true"]').count() == 1
        assert page.locator('[data-fonts-preset="custom"]').get_attribute("aria-pressed") == "true"

        # 字号滑杆：输出与行样张同步
        page.evaluate(
            """() => {
                const input = document.querySelector('[data-fonts-size]');
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(input, '60');
                input.dispatchEvent(new Event('input', {bubbles: true}));
            }"""
        )
        page.wait_for_function(
            """() => document.querySelector('[data-fonts-size-value]')?.textContent === '60px'""",
            timeout=10_000,
        )
        sizes = page.evaluate(
            """() => [...document.querySelectorAll('.asset-fonts-row-specimen')]
                .map(node => getComputedStyle(node).fontSize)"""
        )
        assert sizes and all(size == "60px" for size in sizes), sizes

        # 筛选变化重置滚动到顶部且仅新增一次 /catalog 请求
        catalog_before_narrow = _catalog_request_count(page)
        page.fill('[data-fonts-search]', "Bulk Family 0200")
        _wait_matched(page, 1)
        narrowed = page.evaluate(
            """() => ({
                scrollTop: document.querySelector('[data-fonts-stage-scroll]').scrollTop,
                indices: [...document.querySelectorAll('[data-fonts-family-row]')]
                    .map(row => Number(row.dataset.fontsRowIndex)),
                names: [...document.querySelectorAll('.asset-fonts-row-title strong')].map(node => node.textContent.trim()),
            })"""
        )
        assert narrowed["scrollTop"] == 0
        assert narrowed["indices"] == [0]
        assert narrowed["names"] == ["Bulk Family 0200"]
        assert _catalog_request_count(page) == catalog_before_narrow + 1, "筛选变更应恰好新增 1 次 /catalog 请求"
        assert _library_request_count(page) == 0
        page.locator('[data-fonts-filter-clear]').click()
        _wait_matched(page, 326)
        assert page.locator('[data-fonts-stage-scroll]').evaluate("el => el.scrollTop") == 0
    finally:
        page.close()


_API_OUT_OF_ORDER_SCRIPT = """
(() => {
    window.__qin708CatalogCalls = 0;
    window.__qin708StaleServed = false;
    window.__qin707AddedFaces = [];
    window.__qin707DeletedFaces = [];
    const realFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (url.includes('/api/fonts/catalog')) {
            window.__qin708CatalogCalls += 1;
            if (window.__qin708CatalogCalls === 1) {
                return new Promise(resolve => {
                    setTimeout(() => {
                        window.__qin708StaleServed = true;
                        resolve(new Response(JSON.stringify({
                            data_status: 'ok',
                            total: 99,
                            installed_total: 99,
                            face_total: 99,
                            offset: 0,
                            limit: 60,
                            families: [{
                                family_id: 'stale000000000000',
                                family_name: 'STALE FAMILY',
                                category: 'sans-serif',
                                source: 'local',
                                origin: 'local',
                                installed: true,
                                system: false,
                                faces: [],
                                variable_axes: [],
                                scripts: [],
                                languages: [],
                                language_labels: {},
                                designer: null,
                                manufacturer: null,
                                license: null,
                                license_url: null,
                                copyright: null,
                            }],
                            facets: {categories: [], scripts: [], languages: [], sources: []},
                            index_version: 'fixture',
                            offline: false,
                        }), {status: 200, headers: {'content-type': 'application/json'}}));
                    }, 700);
                });
            }
        }
        return realFetch(input, init);
    };
    if (document.fonts && document.fonts.add && document.fonts.delete) {
        const nativeAdd = document.fonts.add.bind(document.fonts);
        const nativeDelete = document.fonts.delete.bind(document.fonts);
        document.fonts.add = face => {
            window.__qin707AddedFaces.push(face.family);
            return nativeAdd(face);
        };
        document.fonts.delete = face => {
            window.__qin707DeletedFaces.push(face.family);
            return nativeDelete(face);
        };
    }
})();
"""

_DELAYED_FACE_SCRIPT = """
(() => {
    window.__qin707DelayedStarted = 0;
    window.__qin707DelayedResolved = false;
    window.__qin707AddedFaces = [];
    window.__qin707DeletedFaces = [];
    const NativeFontFace = window.FontFace;
    if (NativeFontFace) {
        window.FontFace = function(...args) {
            const face = new NativeFontFace(...args);
            const originalLoad = face.load.bind(face);
            face.load = () => {
                window.__qin707DelayedStarted += 1;
                if (window.__qin707DelayedStarted === 1) {
                    return new Promise((resolve, reject) => {
                        setTimeout(() => {
                            originalLoad().then(value => {
                                window.__qin707DelayedResolved = true;
                                resolve(value);
                            }, error => {
                                window.__qin707DelayedResolved = true;
                                reject(error);
                            });
                        }, 600);
                    });
                }
                return originalLoad();
            };
            return face;
        };
        window.FontFace.prototype = NativeFontFace.prototype;
    }
    if (document.fonts && document.fonts.add && document.fonts.delete) {
        const nativeAdd = document.fonts.add.bind(document.fonts);
        const nativeDelete = document.fonts.delete.bind(document.fonts);
        document.fonts.add = face => {
            window.__qin707AddedFaces.push(face.family);
            return nativeAdd(face);
        };
        document.fonts.delete = face => {
            window.__qin707DeletedFaces.push(face.family);
            return nativeDelete(face);
        };
    }
})();
"""


def test_fonts_async_generation_guards_and_face_cleanup(
    tmp_path: Path, monkeypatch: Any, browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _write_and_register(runtime, _real_otf_entries())
    with TestClient(create_app(), backend_options={}) as client:
        _run_async_scenario(browser, client)


def _run_async_scenario(browser: Any, client: TestClient) -> None:
    # 1) 延迟 API 乱序响应不落地；离页 document.fonts 无残留
    page = _open_page(browser, client, PAGE_URL, init_script=_API_OUT_OF_ORDER_SCRIPT)
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        page.wait_for_function("() => window.__qin708CatalogCalls >= 1", timeout=10_000)
        # 首次字体库请求在途时离开，再进入触发第二次请求（真实数据）
        page.locator('#assetBoardTabs [data-tab="registry"]').click()
        page.wait_for_function("() => !document.querySelector('[data-fonts-workspace]')", timeout=20_000)
        _enter_fonts(page)
        _wait_fonts_ready(page, 1)
        page.wait_for_function("() => window.__qin708StaleServed === true", timeout=10_000)
        _settle_frames(page)
        after_stale = page.evaluate(
            """() => ({
                calls: window.__qin708CatalogCalls,
                matched: document.querySelector('[data-fonts-matched]')?.dataset.fontsMatched,
                total: document.querySelector('[data-fonts-total]')?.dataset.fontsTotal,
                names: [...document.querySelectorAll('.asset-fonts-row-title strong')].map(node => node.textContent.trim()),
            })"""
        )
        assert after_stale["calls"] == 2, after_stale
        assert after_stale["total"] == "1" and after_stale["matched"] == "1", (
            f"过期/乱序 API 响应必须整包丢弃：{after_stale}"
        )
        assert after_stale["names"] == ["Source Han Sans CN"], after_stale["names"]

        # 正常加载的字体已进入 document.fonts
        page.wait_for_function(
            """() => document.querySelectorAll('[data-fonts-face-key][data-fonts-face-state="ready"]').length >= 1""",
            timeout=20_000,
        )
        added = page.evaluate("() => window.__qin707AddedFaces.slice()")
        assert "gwfont-ast_font_normal-0" in added, added

        # 离页清理：document.fonts 不残留 gwfont-* 字体
        page.locator('#assetBoardTabs [data-tab="registry"]').click()
        page.wait_for_function(
            """() => [...document.fonts].every(face => !String(face.family || '').startsWith('gwfont-'))""",
            timeout=20_000,
        )
        cleanup = page.evaluate(
            """() => ({
                added: window.__qin707AddedFaces.slice(),
                deleted: window.__qin707DeletedFaces.slice(),
                remaining: [...document.fonts]
                    .filter(face => String(face.family || '').startsWith('gwfont-'))
                    .map(face => face.family),
            })"""
        )
        assert cleanup["remaining"] == [], cleanup
        assert len(cleanup["deleted"]) >= len(cleanup["added"]) >= 1, cleanup
    finally:
        page.close()

    # 2) 延迟 FontFace 回包：离页后过期代际不得写入 document.fonts；重进后正常加载
    delayed = _open_page(browser, client, PAGE_URL, init_script=_DELAYED_FACE_SCRIPT)
    try:
        _wait_registry_ready(delayed)
        _enter_fonts(delayed)
        _wait_fonts_ready(delayed, 1)
        delayed.wait_for_function("() => window.__qin707DelayedStarted >= 1", timeout=20_000)
        delayed.locator('#assetBoardTabs [data-tab="registry"]').click()
        delayed.wait_for_function("() => !document.querySelector('[data-fonts-workspace]')", timeout=20_000)
        delayed.wait_for_function("() => window.__qin707DelayedResolved === true", timeout=20_000)
        _settle_frames(delayed)
        stale_face = delayed.evaluate(
            """() => ({
                added: window.__qin707AddedFaces.slice(),
                remaining: [...document.fonts]
                    .filter(face => String(face.family || '').startsWith('gwfont-'))
                    .map(face => face.family),
            })"""
        )
        assert stale_face["added"] == [], f"离页后延迟回包的 FontFace 不得串台写入：{stale_face}"
        assert stale_face["remaining"] == [], stale_face

        # 重新进入：新代际正常加载字体
        _enter_fonts(delayed)
        _wait_fonts_ready(delayed, 1)
        delayed.wait_for_function(
            """() => document.querySelectorAll('[data-fonts-face-key][data-fonts-face-state="ready"]').length >= 1""",
            timeout=20_000,
        )
        reloaded = delayed.evaluate(
            """() => ({
                added: window.__qin707AddedFaces.slice(),
                remaining: [...document.fonts]
                    .filter(face => String(face.family || '').startsWith('gwfont-'))
                    .map(face => face.family),
            })"""
        )
        assert "gwfont-ast_font_normal-0" in reloaded["added"], reloaded
        assert "gwfont-ast_font_normal-0" in reloaded["remaining"], reloaded

        delayed.locator('#assetBoardTabs [data-tab="registry"]').click()
        delayed.wait_for_function(
            """() => [...document.fonts].every(face => !String(face.family || '').startsWith('gwfont-'))""",
            timeout=20_000,
        )
    finally:
        delayed.close()


# ---------------------------------------------------------------------------
# AC4：详情浮层 GW-UI-FW-01 / 多字重 / 可变轴 / 降级未标注 / TTC 默认字面
# ---------------------------------------------------------------------------


def test_fonts_detail_floating_surface_axes_and_collection(
    tmp_path: Path, monkeypatch: Any, browser: Any
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _seed_dataset(runtime)
    with TestClient(create_app(), backend_options={}) as client:
        _run_detail_scenario(browser, client)


def _run_detail_scenario(browser: Any, client: TestClient) -> None:
    page = _open_page(browser, client, PAGE_URL)
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 6)

        def row(family_name: str) -> Any:
            return page.locator("[data-fonts-family-row]", has_text=family_name).first

        def open_detail(family_name: str) -> None:
            row(family_name).locator("[data-fonts-detail-open]").click()
            page.wait_for_function(
                "() => Boolean(document.querySelector('[data-fonts-detail-layer]'))", timeout=10_000
            )

        def open_detail_by_row(family_name: str) -> None:
            row(family_name).locator(".asset-fonts-row-title strong").click()
            page.wait_for_function(
                "() => Boolean(document.querySelector('[data-fonts-detail-layer]'))", timeout=10_000
            )

        def wait_detail_closed() -> None:
            page.wait_for_function(
                "() => !document.querySelector('[data-fonts-detail-layer]')", timeout=10_000
            )

        # 1) 可变字体详情：点击列表行打开；GW-UI-FW-01 标记 + 可变轴滑杆
        open_detail_by_row("Variable Sans")
        layer_attrs = page.evaluate(
            """() => {
                const layer = document.querySelector('[data-fonts-detail-layer]');
                const aside = layer?.querySelector('.asset-fonts-detail');
                return {
                    attrs: Object.fromEntries([...layer.attributes].map(attr => [attr.name, attr.value])),
                    dialogRole: aside?.getAttribute('role'),
                    ariaModal: aside?.getAttribute('aria-modal'),
                    axis: (() => {
                        const input = document.querySelector('[data-fonts-axis="wght"]');
                        return input ? {
                            min: input.getAttribute('min'),
                            max: input.getAttribute('max'),
                            value: input.value,
                            output: document.querySelector('[data-fonts-axis-value="wght"]')?.textContent,
                        } : null;
                    })(),
                };
            }"""
        )
        attrs = layer_attrs["attrs"]
        assert attrs.get("data-floating-surface") == "asset-font-detail", attrs
        assert attrs.get("data-floating-kind") == "modal", attrs
        assert attrs.get("data-floating-content") == ".asset-fonts-detail", attrs
        assert attrs.get("data-floating-dismiss") == "outside", attrs
        assert attrs.get("data-floating-escape") == "close-only", attrs
        assert layer_attrs["dialogRole"] == "dialog"
        assert layer_attrs["ariaModal"] == "true"
        assert layer_attrs["axis"] == {"min": "100", "max": "900", "value": "400", "output": "400"}, layer_attrs

        # 拖动可变轴：输出与行/详情样张的 font-variation-settings 同步
        page.evaluate(
            """() => {
                const input = document.querySelector('[data-fonts-axis="wght"]');
                const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
                setter.call(input, '700');
                input.dispatchEvent(new Event('input', {bubbles: true}));
            }"""
        )
        page.wait_for_function(
            """() => document.querySelector('[data-fonts-axis-value="wght"]')?.textContent === '700'""",
            timeout=10_000,
        )
        axis_applied = page.evaluate(
            """() => {
                const rowNode = [...document.querySelectorAll('.asset-fonts-row-specimen')]
                    .find(node => node.closest('[data-fonts-family-row]')?.textContent.includes('Variable Sans'));
                const detailNode = document.querySelector('[data-fonts-detail-face]');
                return {
                    rowSettings: rowNode ? rowNode.style.fontVariationSettings : '',
                    detailSettings: detailNode ? detailNode.style.fontVariationSettings : '',
                };
            }"""
        )
        assert '"wght" 700' in axis_applied["rowSettings"], axis_applied
        assert '"wght" 700' in axis_applied["detailSettings"], axis_applied
        page.locator("[data-fonts-detail-close]").click()
        wait_detail_closed()

        # 2) TTC 集合：按 total 计一次并标注「集合字体默认字面」；聚焦列表行按 Enter 打开；Esc 关闭浮层
        alpha_row_text = row("Alpha One").inner_text()
        assert "集合字体默认字面" in alpha_row_text, alpha_row_text
        assert "TTC" in alpha_row_text, alpha_row_text
        row("Alpha One").focus()
        page.keyboard.press("Enter")
        page.wait_for_function(
            "() => Boolean(document.querySelector('[data-fonts-detail-layer]'))", timeout=10_000
        )
        collection = page.evaluate(
            """() => ({
                note: document.querySelector('[data-fonts-collection-note]')?.textContent ?? '',
                faces: [...document.querySelectorAll('[data-fonts-detail-face]')].map(node => ({
                    key: node.dataset.fontsDetailFace,
                    meta: node.closest('.asset-fonts-detail-face')?.querySelector('header span')?.textContent ?? '',
                })),
            })"""
        )
        assert "集合字体默认字面" in collection["note"], collection
        assert len(collection["faces"]) == 1, collection
        assert collection["faces"][0]["meta"] and "字重 400" in collection["faces"][0]["meta"], collection
        assert "格式 ttc" in collection["faces"][0]["meta"], collection
        page.keyboard.press("Escape")
        wait_detail_closed()

        # 3) 白名单 OTF 多字重详情：2 个字面 350/700 均就绪；点击外部关闭浮层
        open_detail("Source Han Sans CN")
        page.wait_for_function(
            """() => {
                const nodes = [...document.querySelectorAll('[data-fonts-detail-face]')];
                return nodes.length === 2 && nodes.every(node => node.dataset.fontsFaceState === 'ready');
            }""",
            timeout=30_000,
        )
        multi = page.evaluate(
            """() => {
                const faces = [...document.querySelectorAll('[data-fonts-detail-face]')].map(node => ({
                    key: node.dataset.fontsDetailFace,
                    weight: getComputedStyle(node).fontWeight,
                    text: node.textContent.trim(),
                }));
                const meta = Object.fromEntries([...document.querySelectorAll('.asset-fonts-meta > div')]
                    .map(item => [item.querySelector('dt')?.textContent, item.querySelector('dd')?.textContent]));
                return {
                    faces,
                    meta,
                    loaded: [...document.fonts]
                        .filter(face => String(face.family || '').startsWith('gwfont-'))
                        .map(face => [face.family, face.weight, face.status]),
                    layerBox: (() => {
                        const rect = document.querySelector('[data-fonts-detail-layer]').getBoundingClientRect();
                        return {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
                    })(),
                };
            }"""
        )
        assert [item["weight"] for item in multi["faces"]] == ["350", "700"], multi["faces"]
        assert multi["faces"][0]["text"] == multi["faces"][1]["text"]
        assert multi["meta"]["分类"] == "无衬线"
        assert multi["meta"]["来源"] == "本地字体"
        assert "文字系统" in multi["meta"], multi["meta"]
        assert "拉丁" in multi["meta"]["文字系统"] and "汉字" in multi["meta"]["文字系统"], multi["meta"]
        assert multi["meta"]["设计师"]
        assert "SIL Open Font License" in multi["meta"]["授权"]
        assert "Adobe" in multi["meta"]["版权"]
        loaded_families = {item[0] for item in multi["loaded"]}
        assert {"gwfont-ast_font_normal-0", "gwfont-ast_font_bold-0"}.issubset(loaded_families), multi["loaded"]
        # 点击浮层遮罩空白处（内容面板之外）关闭
        box = multi["layerBox"]
        page.mouse.click(box["x"] + 5, box["y"] + 5)
        wait_detail_closed()

        # 4) 降级字体：无值字段显示「未标注」与降级原因
        open_detail("broken-font")
        degraded = page.evaluate(
            """() => {
                const meta = Object.fromEntries([...document.querySelectorAll('.asset-fonts-meta > div')]
                    .map(item => [item.querySelector('dt')?.textContent, item.querySelector('dd')?.textContent]));
                const empty = [...document.querySelectorAll('.asset-fonts-meta-empty')].map(node => node.textContent);
                return {
                    fallback: document.querySelector('.asset-fonts-detail-fallback')?.textContent ?? '',
                    meta,
                    empty,
                };
            }"""
        )
        assert "元数据降级" in degraded["fallback"], degraded
        assert "WOFF2_BROTLI_UNAVAILABLE" in degraded["fallback"], degraded
        for field in ("设计师", "厂商", "授权", "授权链接", "版权", "语言", "文字系统"):
            assert degraded["meta"][field] == "未标注", f"{field} 无值应显示未标注：{degraded['meta']}"
        assert len(degraded["empty"]) >= 7, degraded
        page.locator("[data-fonts-detail-close]").click()
        wait_detail_closed()

        # 离页后详情浮层与 document.fonts 一并清理
        page.locator('#assetBoardTabs [data-tab="registry"]').click()
        page.wait_for_function(
            """() => !document.querySelector('[data-fonts-detail-layer]')
                && [...document.fonts].every(face => !String(face.family || '').startsWith('gwfont-'))""",
            timeout=20_000,
        )
    finally:
        page.close()


# ---------------------------------------------------------------------------
# AC5：响应式 × 双主题无溢出与可读对比度
# ---------------------------------------------------------------------------


_LAYOUT_REPORT = """
() => {
    const q = selector => document.querySelector(selector);
    const box = element => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {
            x: rect.x, y: rect.y, width: rect.width, height: rect.height,
            left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        };
    };
    const root = q('#assetManagerRoot');
    const workspace = q('[data-fonts-workspace]');
    const topbar = q('[data-fonts-topbar]');
    const filters = q('[data-fonts-filters]');
    const stage = q('[data-fonts-stage]');
    const scroll = q('[data-fonts-stage-scroll]');
    const toolbar = q('.asset-fonts-toolbar');
    const row = q('[data-fonts-family-row]');
    const strong = q('.asset-fonts-row-title strong');
    let backgroundElement = row;
    let background = '';
    while (backgroundElement && (!background || background === 'rgba(0, 0, 0, 0)' || background === 'transparent')) {
        background = getComputedStyle(backgroundElement).backgroundColor;
        backgroundElement = backgroundElement.parentElement;
    }
    const treeNode = q('[data-asset-tree-node="system:fonts"]');
    let rackRuleColumns = '';
    const visitRules = (ruleList) => {
        if (!ruleList) return;
        for (const rule of ruleList) {
            if (rule.selectorText && rule.selectorText.includes('.asset-manager-root-rack')
                && String(rule.style.gridTemplateColumns || '').includes('240px')) {
                rackRuleColumns = rule.style.gridTemplateColumns;
            }
            if (rule.styleSheet) {
                try { visitRules(rule.styleSheet.cssRules); } catch (_) {}
            }
            if (rule.cssRules) {
                try { visitRules(rule.cssRules); } catch (_) {}
            }
        }
    };
    for (const sheet of document.styleSheets) {
        try { visitRules(sheet.cssRules); } catch (_) { continue; }
    }
    return {
        innerWidth: window.innerWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        rootClass: root ? root.className : '',
        gridColumns: root ? getComputedStyle(root).gridTemplateColumns : '',
        rackRuleColumns,
        workspace: box(workspace),
        topbar: box(topbar),
        topbarOverflow: topbar ? topbar.scrollWidth - topbar.clientWidth : null,
        filters: box(filters),
        stage: box(stage),
        scroll: box(scroll),
        toolbar: box(toolbar),
        row: box(row),
        tree: box(q('.asset-tree-panel')),
        treeNodeVisible: Boolean(treeNode && treeNode.getBoundingClientRect().width > 0),
        filtersOverflow: filters ? filters.scrollWidth - filters.clientWidth : null,
        stageOverflow: stage ? stage.scrollWidth - stage.clientWidth : null,
        scrollOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : null,
        color: strong ? getComputedStyle(strong).color : '',
        background,
    };
}
"""

_DETAIL_GEOMETRY = """
() => {
    const layer = document.querySelector('[data-fonts-detail-layer]');
    const aside = layer ? layer.querySelector('.asset-fonts-detail') : null;
    const box = element => {
        if (!element) return null;
        const rect = element.getBoundingClientRect();
        return {left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height};
    };
    return {
        innerWidth: window.innerWidth,
        layer: box(layer),
        aside: box(aside),
        layerOverflow: layer ? layer.scrollWidth - layer.clientWidth : null,
        asideOverflow: aside ? aside.scrollWidth - aside.clientWidth : null,
    };
}
"""


@pytest.mark.parametrize("theme", ["dark", "light"])
@pytest.mark.parametrize("width", [724, 900, 1440, 1920])
def test_fonts_layout_responsive_themes_and_detail_geometry(
    tmp_path: Path,
    monkeypatch: Any,
    browser: Any,
    width: int,
    theme: str,
) -> None:
    runtime = _runtime(tmp_path, monkeypatch)
    _seed_dataset(runtime)
    with TestClient(create_app(), backend_options={}) as client:
        _run_layout_scenario(browser, client, width, theme)


def _run_layout_scenario(browser: Any, client: TestClient, width: int, theme: str) -> None:
    page = _open_page(browser, client, PAGE_URL, viewport={"width": width, "height": 900})
    try:
        _wait_registry_ready(page)
        _enter_fonts(page)
        _wait_fonts_ready(page, 6)
        page.evaluate(
            """nextTheme => {
                const root = document.documentElement;
                root.dataset.theme = nextTheme;
                for (const name of ['theme-dark', 'theme-light', 'studio-theme-dark', 'studio-theme-light']) {
                    root.classList.remove(name);
                }
                root.classList.add(`theme-${nextTheme}`, `studio-theme-${nextTheme}`);
            }""",
            theme,
        )
        page.set_viewport_size({"width": width, "height": 900})
        page.wait_for_function(
            """expected => window.innerWidth === expected
                && Boolean(document.querySelector('[data-fonts-family-row]'))""",
            arg=width,
            timeout=15_000,
        )
        _settle_frames(page)

        context = f"theme={theme}, width={width}"
        report = page.evaluate(_LAYOUT_REPORT)
        assert "asset-manager-root-fonts" in report["rootClass"], f"{context}; {report['rootClass']}"
        assert "asset-manager-root-rack" in report["rootClass"], f"{context}; {report['rootClass']}"
        assert report["innerWidth"] == width
        assert report["docScrollWidth"] <= width + 1, f"{context}; 文档横向溢出 {report}"
        assert report["bodyScrollWidth"] <= width + 1, f"{context}; body 横向溢出 {report}"
        assert report["workspace"] and report["workspace"]["right"] <= width + 1, context
        for key in ("topbar", "filters", "stage", "toolbar", "row"):
            rect = report[key]
            assert rect is not None, f"{context}; 缺少 {key}"
            assert rect["width"] > 0 and rect["height"] > 0, f"{context}; {key}={rect}"
            assert rect["left"] >= -0.5 and rect["right"] <= width + 1, f"{context}; {key} 越界 {rect}"
        assert report["topbarOverflow"] <= 0, f"{context}; 顶部页签栏横向溢出 {report['topbarOverflow']}"
        assert abs(report["row"]["height"] - ROW_HEIGHT) <= 1, f"{context}; 行高应为 {ROW_HEIGHT}: {report['row']}"
        assert report["filtersOverflow"] <= 0, f"{context}; 筛选栏横向溢出 {report['filtersOverflow']}"
        assert report["stageOverflow"] <= 0, f"{context}; 舞台横向溢出 {report['stageOverflow']}"
        assert report["scrollOverflow"] <= 0, f"{context}; 滚动区横向溢出 {report['scrollOverflow']}"
        if width >= 1440:
            assert "240px" in report["rackRuleColumns"], (
                f"{context}; 机架 240px 中栏契约保持：{report['rackRuleColumns']}"
            )
            assert report["tree"] and report["tree"]["width"] > 0, f"{context}; 左树面板不可见"
            assert report["treeNodeVisible"] is True, f"{context}; 左树字体库节点不可见"

        ratio = _contrast_ratio(report["color"], report["background"])
        assert ratio >= 4.5, (
            f"{context}; 字体行标题对比度不足 {ratio:.2f}: color={report['color']}, bg={report['background']}"
        )

        # 详情浮层：窄/宽视口与双主题均不横向溢出
        page.locator("[data-fonts-family-row]", has_text="Source Han Sans CN").first.locator(
            "[data-fonts-detail-open]"
        ).click()
        page.wait_for_function(
            "() => Boolean(document.querySelector('[data-fonts-detail-layer]'))", timeout=10_000
        )
        _settle_frames(page)
        geometry = page.evaluate(_DETAIL_GEOMETRY)
        detail_context = f"{context}; detail={geometry}"
        assert geometry["layer"] and geometry["aside"], detail_context
        assert geometry["layer"]["right"] <= width + 1, detail_context
        assert geometry["aside"]["width"] > 0 and geometry["aside"]["right"] <= width + 1, detail_context
        assert geometry["aside"]["left"] >= geometry["layer"]["left"] - 1, detail_context
        assert geometry["layerOverflow"] <= 0, detail_context
        assert geometry["asideOverflow"] <= 0, detail_context
        page.locator("[data-fonts-detail-close]").click()
        page.wait_for_function(
            "() => !document.querySelector('[data-fonts-detail-layer]')", timeout=10_000
        )
    finally:
        page.close()
