"""QIN-694 独立 QA：资产库顶栏类型卡固有宽、扩宽与横滚。

真实 Chrome + 真实外壳页 assets.html（含真实 asset-manager.html iframe 与两套 CSS）
+ 真实 TestClient 路由桥。真实注册表种子 + 长计数文本（千分位）驱动 AC2。
覆盖 724/900/1440/1920 × 侧栏展开/收起 × dark/light，含滚轮与命中测试。
"""

from __future__ import annotations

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
from playwright.sync_api import sync_playwright

from fastapi.testclient import TestClient
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo
from gw.core import storage

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
PAGE_URL = "http://testserver/static/pages/assets.html"
WIDTHS = (724, 900, 1440, 1920)
THEMES = ("dark", "light")
LONG_COUNTS = {
    "资产总量": "7,488",
    "图片": "1,024",
    "视频": "2,048",
    "音频": "512",
    "文档": "256",
    "模型": "128",
    "字体": "64",
    "画布": "32",
    "其他": "16",
}
NAV_LABELS = ("项目", "剧本", "提示词", "LUT")


def _png() -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", (64, 48), (60, 90, 120)).save(buffer, format="PNG")
    return buffer.getvalue()


def _seed(root: Path) -> None:
    root.mkdir(parents=True, exist_ok=True)
    source = root / "qa694-sample.png"
    source.write_bytes(_png())
    root_id, canonical = storage.location_identity(source)
    info = source.stat()
    assets: dict[str, Any] = {}
    kinds = ["image"] * 3 + ["video"] * 3 + ["audio"] * 3 + ["document"] * 3 + ["model"] * 2 + ["font"] * 2 + ["canvas_asset"] * 2 + ["other"] * 2
    for index, kind in enumerate(kinds):
        asset_id = f"qa694_{kind}_{index:02d}"
        assets[asset_id] = {
            "id": asset_id,
            "asset_id": asset_id,
            "name": f"qa694-{kind}-{index}.png",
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
    raw = asset_repo._blank()
    raw["assets"] = assets
    storage.save(asset_repo.NS_REGISTRY, raw)
    asset_repo._REGISTRY_SNAPSHOT_CACHE = None
    asset_repo._SNAPSHOT_PATHS_CACHE = None


# 分类计数按真实扩展名派生，种子只含 PNG，故在 facets 层注入各类型计数驱动 AC2 的千分位与完整单行。
# 只改展示计数（categories/kinds），列表与筛选仍走真实注册表数据。
FACET_COUNTS = {"image": 3000, "video": 2500, "audio": 1000, "document": 700, "model": 200, "font": 60, "other": 20, "lut": 10}
EXPECTED_TOTAL = sum(FACET_COUNTS.values()) - FACET_COUNTS["lut"]


def _rewrite(path: str, response: Any) -> tuple[int, bytes]:
    if path == "/api/asset-registry/facets":
        payload = json.loads(response.content)
        fabricated = [{"name": name, "count": count} for name, count in FACET_COUNTS.items()]
        payload["categories"] = fabricated
        payload["kinds"] = fabricated
        return 200, json.dumps(payload, ensure_ascii=False).encode("utf-8")
    if path == "/api/asset-registry/assets" and response.status_code == 200:
        payload = json.loads(response.content)
        payload["total"] = EXPECTED_TOTAL
        return 200, json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return response.status_code, response.content


def _serve(client: TestClient, route: Any) -> None:
    parsed = urlsplit(route.request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    headers = {"authorization": AUTH["Authorization"], "x-user-role": AUTH["X-User-Role"]}
    for name in ("accept", "content-type", "if-none-match", "cookie"):
        value = route.request.headers.get(name)
        if value:
            headers[name] = value
    request_path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(route.request.method, request_path, headers=headers, content=route.request.post_data)
    response_headers = {"content-type": response.headers.get("content-type", "text/plain")}
    for name in ("cache-control", "etag", "vary", "location"):
        value = response.headers.get(name)
        if value:
            response_headers[name] = value
    status, body = _rewrite(parsed.path, response)
    if status == 206:
        status = 200
    route.fulfill(status=status, body=body, headers=response_headers)


READ_JS = """() => {
  const stats = document.querySelector('.registry-overview-stats');
  const shell = document.querySelector('.registry-overview-shell');
  const cards = [...document.querySelectorAll('.registry-overview-stats .registry-stat-card')];
  const primary = document.querySelector('.registry-overview-stats .registry-stat-card.primary');
  if (!stats || !shell || cards.length !== 13 || !primary) return {error: `missing cards=${cards.length}`};
  const box = el => { const r = el.getBoundingClientRect(); return {
      x: Math.round(r.x*100)/100, y: Math.round(r.y*100)/100, right: Math.round(r.right*100)/100,
      bottom: Math.round(r.bottom*100)/100, w: Math.round(r.width*100)/100, h: Math.round(r.height*100)/100}; };
  const clip = el => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {text: (el.textContent || '').trim(), client: Math.round(el.clientWidth), scroll: Math.round(el.scrollWidth),
              clipped: el.scrollWidth > el.clientWidth + 1, nowrap: cs.whiteSpace === 'nowrap',
              textOverflow: cs.textOverflow, overflow: cs.overflow,
              font: `${cs.fontSize}/${cs.lineHeight} ${cs.fontFamily.split(',')[0]}`,
              width: Math.round(el.getBoundingClientRect().width * 100) / 100};
  };
  const shellCS = getComputedStyle(shell);
  const pad = (parseFloat(shellCS.paddingLeft) || 0) + (parseFloat(shellCS.paddingRight) || 0);
  const available = Math.round((shell.clientWidth - pad) * 100) / 100;
  const saved = {width: stats.style.width, grid: stats.style.gridTemplateColumns, max: stats.style.maxWidth};
  stats.style.maxWidth = 'none';
  stats.style.width = 'max-content';
  stats.style.gridTemplateColumns = 'max-content repeat(12, max-content)';
  const intrinsic = Math.ceil(Number(stats.scrollWidth) || 0);
  stats.style.width = saved.width;
  stats.style.gridTemplateColumns = saved.grid;
  stats.style.maxWidth = saved.max;
  const cs = getComputedStyle(primary);
  const badge = primary.querySelector('em');
  const label = primary.querySelector('small');
  const overlap = badge && label ? Math.round((label.getBoundingClientRect().right - badge.getBoundingClientRect().left) * 100) / 100 : null;
  const list = document.querySelector('.registry-assets-scroll');
  const rows = new Set(cards.map(card => Math.round(card.getBoundingClientRect().top)));
  const primaryCS = getComputedStyle(primary);
  const icon = primary.querySelector('.registry-stat-icon');
  const svg = primary.querySelector('.registry-stat-icon svg');
  const name = primary.querySelector('small');
  const count = primary.querySelector('strong');
  const ratio = primary.querySelector('em');
  const active = cards.filter(card => card.classList.contains('active') || card.getAttribute('aria-pressed') === 'true');
  return {
    error: null,
    theme: document.documentElement.getAttribute('data-theme'),
    bodyBg: getComputedStyle(document.body).backgroundColor,
    iframeWidth: Math.round(window.innerWidth),
    iframeHeight: Math.round(window.innerHeight),
    rowCount: rows.size,
    cardCount: cards.length,
    names: cards.map(card => clip(card.querySelector('small'))),
    counts: cards.map(card => clip(card.querySelector('strong'))),
    ratios: cards.map(card => clip(card.querySelector('em'))),
    cardBoxes: cards.map(box),
    rowGap: getComputedStyle(stats).gap,
    primarySpec: {
        minHeight: primaryCS.minHeight, height: Math.round(box(primary).h),
        paddingTop: primaryCS.paddingTop, paddingLeft: primaryCS.paddingLeft,
        radius: primaryCS.borderTopLeftRadius, gap: primaryCS.columnGap,
        nameFont: name && getComputedStyle(name).fontSize,
        countFont: count && getComputedStyle(count).fontSize,
        ratioFont: ratio && getComputedStyle(ratio).fontSize,
        iconBox: icon && {w: Math.round(box(icon).w), h: Math.round(box(icon).h)},
        svgBox: svg && {w: Math.round(box(svg).w), h: Math.round(box(svg).h)},
        gridColumns: primaryCS.gridTemplateColumns,
    },
    statsBox: box(stats),
    shellBox: box(shell),
    available, intrinsic,
    inlineWidth: stats.style.width || null,
    statsClientWidth: stats.clientWidth,
    statsScrollWidth: stats.scrollWidth,
    overflows: stats.scrollWidth - stats.clientWidth > 1,
    scrollLeft: Math.round(stats.scrollLeft),
    listTop: list ? Math.round(list.scrollTop) : null,
    listScrollable: list ? list.scrollHeight > list.clientHeight + 1 : null,
    docY: Math.round(window.scrollY),
    primaryBadgeLabelOverlapPx: overlap,
    activeCards: active.map(card => (card.querySelector('small') || {}).textContent || ''),
    primaryBorderColor: primaryCS.borderColor,
    primaryShadow: primaryCS.boxShadow.slice(0, 40),
  };
}"""

INJECT_COUNTS_JS = """(counts) => {
  const cards = [...document.querySelectorAll('.registry-overview-stats .registry-stat-card')];
  for (const card of cards) {
    const name = card.querySelector('small')?.textContent?.trim();
    const strong = card.querySelector('strong');
    if (strong && counts[name]) strong.textContent = counts[name];
  }
  return cards.length;
}"""


class Checker:
    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []

    def check(self, name: str, ok: bool, detail: Any = None) -> None:
        self.items.append({"check": name, "ok": bool(ok), "detail": detail})

    def failures(self) -> list[dict[str, Any]]:
        return [item for item in self.items if not item["ok"]]


def _expected(available: float, intrinsic: float) -> tuple[str, float]:
    constrained = (available - 96) * 2 / 3 + 96
    if intrinsic <= constrained:
        return "constrained", constrained
    if intrinsic <= available:
        return "expanded", intrinsic
    return "scroll", available


def main() -> int:
    out = Path(sys.argv[1]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="qa694-"))
    data = tmp / "data"
    roots = tmp / "roots"
    data.mkdir()
    roots.mkdir()
    os.environ.update(
        {
            "GW_RUNTIME_MODE": "test",
            "GW_AUTH_MODE": "local",
            "GW_DATA_DIR": str(data),
            "GW_LOCAL_AUTH_DB": str(tmp / "auth" / "auth.sqlite3"),
            "GW_VIDEO_DATA_DIR": str(tmp / "video"),
            "GW_ALLOWED_ROOTS": str(roots),
            "GW_DISABLE_AGENT_INTEGRATION": "1",
            "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
        }
    )
    _seed(roots)
    check = Checker()
    rows: list[dict[str, Any]] = []
    page_errors: list[str] = []

    with TestClient(create_app()) as client, sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        try:
            for theme in THEMES:
                for width in WIDTHS:
                    for collapsed in (False, True):
                        page = browser.new_page(viewport={"width": width, "height": 900})
                        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
                        page.route("**/*", lambda route: _serve(client, route))
                        page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=60_000)
                        page.wait_for_function("() => Boolean(document.getElementById('assetVaultFrame'))", timeout=30_000)
                        page.evaluate("t => { document.documentElement.setAttribute('data-theme', t); document.documentElement.classList.toggle('theme-light', t === 'light'); }", theme)
                        page.wait_for_function("() => Boolean(document.getElementById('assetVaultSidebar'))", timeout=20_000)
                        page.evaluate(
                            "collapsed => document.getElementById('assetVaultSidebar').classList.toggle('is-collapsed', collapsed)",
                            collapsed,
                        )
                        page.wait_for_function(
                            "collapsed => { const s = document.getElementById('assetVaultSidebar'); const w = s.getBoundingClientRect().width; return collapsed ? w < 8 : w >= 200; }",
                            arg=collapsed,
                            timeout=20_000,
                        )
                        frame = next((f for f in page.frames if "asset-manager.html" in f.url), None)
                        assert frame is not None, "外壳未加载真实 asset-manager iframe"
                        frame.wait_for_function(
                            """() => Boolean(document.querySelector('link[href*="asset-vault.css"]') && document.querySelector('.registry-overview-stats .registry-stat-card'))""",
                            timeout=40_000,
                        )
                        frame.evaluate(
                            """theme => {
                                const root = document.documentElement;
                                root.setAttribute('data-theme', theme);
                                for (const name of ['theme-dark','theme-light','studio-theme-dark','studio-theme-light']) root.classList.remove(name);
                                root.classList.add(`theme-${theme}`, `studio-theme-${theme}`);
                            }""",
                            theme,
                        )
                        frame.wait_for_function("t => document.documentElement.getAttribute('data-theme') === t", arg=theme, timeout=10_000)
                        # 真实注册表渲染 13 卡；注入长计数（千分位）以覆盖 AC2 的完整单行要求。
                        frame.wait_for_function("() => document.querySelectorAll('.registry-overview-stats .registry-stat-card').length === 13", timeout=30_000)
                        frame.wait_for_function(
                            """total => {
                                const primary = document.querySelector('.registry-overview-stats .registry-stat-card.primary strong');
                                return primary && primary.textContent.trim() === total;
                            }""",
                            arg=format(EXPECTED_TOTAL, ","),
                            timeout=20_000,
                        )
                        frame.evaluate(
                            "() => document.querySelectorAll('.asset-review-layer').forEach(node => node.remove())"
                        )
                        # 由产品自身 resize/ResizeObserver 重算行宽（不直接调用模块内函数）。
                        page.set_viewport_size({"width": width + 1, "height": 900})
                        page.set_viewport_size({"width": width, "height": 900})
                        frame.wait_for_function(
                            "() => Boolean(document.querySelector('.registry-overview-stats')?.style.width)", timeout=20_000
                        )
                        page.wait_for_timeout(400)

                        data_row = frame.evaluate(READ_JS)
                        tag = f"{theme}.{width}.{'collapsed' if collapsed else 'expanded'}"
                        check.check(f"{tag}.read_ok", not data_row.get("error"), data_row.get("error"))
                        if data_row.get("error"):
                            page.close()
                            continue
                        check.check(f"{tag}.theme", data_row["theme"] == theme, data_row["theme"])
                        check.check(f"{tag}.single_row_13", data_row["rowCount"] == 1 and data_row["cardCount"] == 13,
                                    {"rows": data_row["rowCount"], "cards": data_row["cardCount"]})
                        spec = data_row["primarySpec"]
                        check.check(f"{tag}.card_spec",
                                    spec["minHeight"] == "44px" and abs(spec["height"] - 44) <= 1.5
                                    and spec["paddingTop"] == "5px" and spec["paddingLeft"] == "9px"
                                    and spec["radius"] == "9px" and data_row["rowGap"] == "8px",
                                    {"spec": spec, "rowGap": data_row["rowGap"]})
                        svg_ok = spec["svgBox"] is None or spec["svgBox"]["w"] == 13
                        check.check(f"{tag}.name_count_sizes",
                                    spec["nameFont"] == "12px" and spec["countFont"] == "14px" and spec["ratioFont"] == "11px"
                                    and spec["iconBox"] and spec["iconBox"]["w"] == 16 and svg_ok,
                                    {"spec": spec})
                        clipped = [
                            (group, item)
                            for group in ("names", "counts", "ratios")
                            for item in data_row[group]
                            if item and (item["clipped"] or not item["nowrap"])
                        ]
                        check.check(f"{tag}.no_clip_nowrap", not clipped, clipped[:3])
                        check.check(f"{tag}.primary_count_commas",
                                    data_row["counts"][0]["text"] == format(EXPECTED_TOTAL, ",") and "," in data_row["counts"][0]["text"],
                                    data_row["counts"][0])
                        check.check(f"{tag}.badge_no_overlap",
                                    data_row["primaryBadgeLabelOverlapPx"] is not None and data_row["primaryBadgeLabelOverlapPx"] <= 0.5,
                                    data_row["primaryBadgeLabelOverlapPx"])
                        mode, expected = _expected(data_row["available"], data_row["intrinsic"])
                        check.check(f"{tag}.width_mode", abs(data_row["statsBox"]["w"] - expected) <= 2,
                                    {"mode": mode, "expected": round(expected, 1), "actual": data_row["statsBox"]["w"],
                                     "available": data_row["available"], "intrinsic": data_row["intrinsic"],
                                     "inline": data_row["inlineWidth"]})
                        check.check(f"{tag}.overflow_matches_mode", data_row["overflows"] == (mode == "scroll"),
                                    {"mode": mode, "overflows": data_row["overflows"]})
                        if mode == "constrained" and width in (1920, 1440):
                            check.check(f"{tag}.constrained_keeps_gutter",
                                        data_row["statsBox"]["right"] <= data_row["shellBox"]["right"] - 20,
                                        {"statsRight": data_row["statsBox"]["right"], "shellRight": data_row["shellBox"]["right"], "mode": mode})
                        if mode == "expanded":
                            check.check(f"{tag}.expanded_uses_intrinsic",
                                        abs(data_row["statsBox"]["w"] - data_row["intrinsic"]) <= 2,
                                        {"width": data_row["statsBox"]["w"], "intrinsic": data_row["intrinsic"], "mode": mode})
                        if width in (900, 724):
                            check.check(f"{tag}.narrow_scrolls", mode == "scroll" and data_row["overflows"],
                                        {"mode": mode, "available": data_row["available"], "intrinsic": data_row["intrinsic"]})
                        check.check(f"{tag}.no_page_overflow",
                                    frame.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth") <= 1, None)

                        # 选中态：点「图片」类型卡后，跨宽度/横滚仍保留
                        image_card = frame.locator('.registry-overview-stats .registry-stat-card[data-registry-stat="图片"]')
                        if image_card.count() == 0:
                            image_card = frame.locator('.registry-overview-stats .registry-stat-card', has_text="图片").first
                        image_card.evaluate("el => el.click()")
                        page.wait_for_timeout(600)
                        active_after = frame.evaluate(READ_JS)["activeCards"]
                        check.check(f"{tag}.selection_active", "图片" in active_after, active_after)
                        frame.evaluate("() => { document.querySelector('.registry-overview-stats').scrollLeft = 200; }")
                        page.wait_for_timeout(200)
                        after_scroll = frame.evaluate(READ_JS)
                        check.check(f"{tag}.selection_kept_after_scroll",
                                    "图片" in after_scroll["activeCards"]
                                    and after_scroll["counts"][1]["text"] == format(FACET_COUNTS["image"], ",")
                                    and not after_scroll["counts"][1]["clipped"],
                                    {"active": after_scroll["activeCards"], "count": after_scroll["counts"][1],
                                     "scrollLeft": after_scroll["scrollLeft"]})
                        frame.evaluate("() => { document.querySelector('.registry-overview-stats').scrollLeft = 0; }")

                        rows.append({
                            "theme": theme, "width": width, "collapsed": collapsed,
                            "iframeWidth": data_row["iframeWidth"], "mode": mode,
                            "available": data_row["available"], "intrinsic": data_row["intrinsic"],
                            "statsWidth": data_row["statsBox"]["w"], "inlineWidth": data_row["inlineWidth"],
                            "overflows": data_row["overflows"], "rowCount": data_row["rowCount"],
                            "primarySpec": spec, "bodyBg": data_row["bodyBg"],
                            "active": active_after,
                        })
                        if theme == "dark" and ((width == 1440 and not collapsed) or (width == 724 and not collapsed)):
                            page.screenshot(path=str(out / f"694-{width}-{'collapsed' if collapsed else 'expanded'}-dark.png"))
                        page.close()

            # 滚轮：悬停统计条 → 只横滚本排；悬停列表 → 不动本排；Shift+滚轮不改卡面。
            for width, collapsed in ((724, False), (1440, False), (1920, True)):
                page = browser.new_page(viewport={"width": width, "height": 900})
                page.on("pageerror", lambda exc: page_errors.append(str(exc)))
                page.route("**/*", lambda route: _serve(client, route))
                page.goto(PAGE_URL, wait_until="domcontentloaded", timeout=60_000)
                page.wait_for_function("() => Boolean(document.getElementById('assetVaultFrame'))", timeout=30_000)
                page.evaluate("collapsed => document.getElementById('assetVaultSidebar').classList.toggle('is-collapsed', collapsed)", collapsed)
                page.wait_for_function(
                    "collapsed => { const s = document.getElementById('assetVaultSidebar'); const w = s.getBoundingClientRect().width; return collapsed ? w < 8 : w >= 200; }",
                    arg=collapsed, timeout=20_000,
                )
                frame = next((f for f in page.frames if "asset-manager.html" in f.url), None)
                frame.wait_for_function("() => document.querySelectorAll('.registry-overview-stats .registry-stat-card').length === 13", timeout=40_000)
                frame.wait_for_function(
                    """total => {
                        const primary = document.querySelector('.registry-overview-stats .registry-stat-card.primary strong');
                        return primary && primary.textContent.trim() === total;
                    }""",
                    arg=format(EXPECTED_TOTAL, ","),
                    timeout=20_000,
                )
                frame.evaluate("() => document.querySelectorAll('.asset-review-layer').forEach(node => node.remove())")
                page.set_viewport_size({"width": width + 1, "height": 900})
                page.set_viewport_size({"width": width, "height": 900})
                frame.wait_for_function("() => Boolean(document.querySelector('.registry-overview-stats')?.style.width)", timeout=20_000)
                # 尺寸复位会触发产品自身重渲染，等它落定后再发滚轮，避免把重渲染清零误判成滚轮无效。
                page.wait_for_timeout(1500)
                frame_el = next(el for el in page.query_selector_all("iframe") if "asset-manager.html" in (el.get_attribute("src") or ""))
                origin = frame_el.bounding_box()
                tag = f"wheel.{width}.{'collapsed' if collapsed else 'expanded'}"

                def wheel_at(selector: str, dy: int, shift: bool = False) -> dict[str, Any]:
                    target = frame.evaluate(
                        """sel => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect();
                            return {x: r.x + r.width / 2, y: r.y + r.height / 2}; }""",
                        selector,
                    )
                    assert target, selector
                    page.mouse.move(origin["x"] + target["x"], origin["y"] + target["y"])
                    before = frame.evaluate(READ_JS)
                    if shift:
                        page.keyboard.down("Shift")
                        page.mouse.wheel(0, 240)
                        page.keyboard.up("Shift")
                    else:
                        page.mouse.wheel(0, dy)
                    samples = []
                    for _ in range(8):
                        page.wait_for_timeout(120)
                        samples.append(frame.evaluate("() => document.querySelector('.registry-overview-stats').scrollLeft"))
                    hit = frame.evaluate(
                        """pt => { const el = document.elementFromPoint(pt.x, pt.y);
                            return el ? {tag: el.tagName, cls: typeof el.className === 'string' ? el.className.slice(0, 50) : '',
                                inShell: !!el.closest('.registry-overview-shell')} : null; }""",
                        {"x": target["x"], "y": target["y"]},
                    )
                    after = frame.evaluate(READ_JS)
                    after["maxScrollLeftSeen"] = max(samples) if samples else after["scrollLeft"]
                    return {"before": before, "after": after, "hit": hit}

                hover_row = wheel_at(".registry-overview-shell", 240)
                if hover_row["before"]["overflows"]:
                    moved = max(hover_row["after"]["scrollLeft"], hover_row["after"]["maxScrollLeftSeen"])
                    check.check(f"{tag}.wheel_scrolls_row", moved > hover_row["before"]["scrollLeft"],
                                {"before": hover_row["before"]["scrollLeft"], "after": hover_row["after"]["scrollLeft"],
                                 "maxSeen": hover_row["after"]["maxScrollLeftSeen"], "hit": hover_row["hit"]})
                else:
                    check.check(f"{tag}.wheel_no_move_when_fits", hover_row["after"]["scrollLeft"] == hover_row["before"]["scrollLeft"],
                                {"before": hover_row["before"]["scrollLeft"], "after": hover_row["after"]["scrollLeft"]})
                check.check(f"{tag}.wheel_list_untouched", hover_row["after"]["listTop"] == hover_row["before"]["listTop"],
                            {"before": hover_row["before"]["listTop"], "after": hover_row["after"]["listTop"]})
                check.check(f"{tag}.wheel_doc_untouched", hover_row["after"]["docY"] == hover_row["before"]["docY"],
                            {"before": hover_row["before"]["docY"], "after": hover_row["after"]["docY"]})

                hover_list = wheel_at(".registry-assets-scroll", 240)
                check.check(f"{tag}.list_wheel_row_untouched", hover_list["after"]["scrollLeft"] == hover_list["before"]["scrollLeft"],
                            {"before": hover_list["before"]["scrollLeft"], "after": hover_list["after"]["scrollLeft"]})
                check.check(f"{tag}.list_wheel_moves_list",
                            hover_list["after"]["listTop"] > hover_list["before"]["listTop"] or not hover_list["before"]["listScrollable"],
                            {"before": hover_list["before"]["listTop"], "after": hover_list["after"]["listTop"]})

                shift_row = wheel_at(".registry-overview-shell", 0, shift=True)
                check.check(f"{tag}.shift_wheel_keeps_card_width",
                            abs(shift_row["after"]["cardBoxes"][0]["w"] - shift_row["before"]["cardBoxes"][0]["w"]) < 0.6,
                            {"before": shift_row["before"]["cardBoxes"][0]["w"], "after": shift_row["after"]["cardBoxes"][0]["w"]})
                page.close()

            result = {"checks": check.items, "failures": check.failures(), "rows": rows, "page_errors": page_errors[:10]}
            (out / "qa-694-result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
            print("PAGE_ERRORS", len(page_errors))
            print("TOTAL", len(check.items), "FAIL", len(check.failures()))
            for item in check.failures():
                print("FAIL", item["check"], json.dumps(item["detail"], ensure_ascii=False)[:240])
        finally:
            browser.close()
    return 0 if not check.failures() else 1


if __name__ == "__main__":
    raise SystemExit(main())
