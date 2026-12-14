"""QIN-711 隔离沙盒真实浏览器证据采集脚本（只读验证，无本地绝对路径落盘）。"""

from __future__ import annotations

import argparse
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import uvicorn
from PIL import Image
from playwright.sync_api import sync_playwright


def _git_head_sha(repo_root: Path) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo_root), "rev-parse", "HEAD"],
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


def run_verification(repo_root: Path, output_path: Path) -> dict:
    if str(repo_root) not in sys.path:
        sys.path.insert(0, str(repo_root))
    os.chdir(repo_root)
    from gw.api.app import create_app
    from gw.asset_registry import repository as asset_repo
    from gw.core import storage
    from gw.media import repository as media_repo

    head_sha = _git_head_sha(repo_root)
    results: dict = {
        "issue": 945,
        "pr": 946,
        "branch": "qin-711",
        "head_sha": head_sha,
        "timing_definition": {
            "e2e_goto_to_visible_ready_ms": "从 page.goto() 开始至首屏可见缩略图（rect.top <= window.innerHeight + 96）全部 complete && naturalWidth > 0",
            "cards_mount_to_visible_ready_ms": "从 .registry-card img 节点挂载至首屏可见缩略图全部 complete && naturalWidth > 0",
        },
        "browsers": {},
    }

    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        root_dir = Path(tmp)
        data = root_dir / "data"
        roots = root_dir / "roots"
        auth = root_dir / "auth" / "auth.sqlite3"
        video = root_dir / "video"
        data.mkdir()
        roots.mkdir()
        auth.parent.mkdir()
        video.mkdir()

        os.environ["GW_RUNTIME_MODE"] = "test"
        os.environ["GW_AUTH_MODE"] = "local"
        os.environ["GW_DATA_DIR"] = str(data)
        os.environ["GW_LOCAL_AUTH_DB"] = str(auth)
        os.environ["GW_VIDEO_DATA_DIR"] = str(video)
        os.environ["GW_ALLOWED_ROOTS"] = str(roots)
        os.environ["GW_DISABLE_AGENT_INTEGRATION"] = "1"

        media_repo.patch_thumbnail_settings(
            {
                "mode": "source",
                "directory": "",
                "cache_folder": "god-cache",
                "width": 256,
                "format": "jxl",
            }
        )

        assets_map = {}
        for index in range(60):
            img_path = roots / f"ComfyUI_{index:05d}_.png"
            im = Image.new(
                "RGB",
                (512, 512),
                ((index * 17) % 255, (index * 37) % 255, (index * 53) % 255),
            )
            buf = io.BytesIO()
            im.save(buf, format="PNG")
            img_path.write_bytes(buf.getvalue())
            root_id, canonical = storage.location_identity(img_path)
            info = img_path.stat()
            asset_id = f"qin711_{index:03d}"
            assets_map[asset_id] = {
                "id": asset_id,
                "asset_id": asset_id,
                "name": img_path.name,
                "kind": "image",
                "display_path": str(img_path),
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
                "created_at": "2026-12-14T00:00:00Z",
                "updated_at": "2026-12-14T00:00:00Z",
                "hidden": False,
                "archived": False,
                "is_remote": False,
                "metadata": {"width": 512, "height": 512},
                "tags": [],
                "relations": [],
            }

        raw = asset_repo._blank()
        raw["assets"] = assets_map
        storage.save(asset_repo.NS_REGISTRY, raw)
        asset_repo._REGISTRY_SNAPSHOT_CACHE = None

        # 对前 30 张走默认 jxl 配置预热，形成 30 预热 + 30 冷生成混合首屏
        for index in range(30):
            media_repo._run_auto_preview_item(f"qin711_{index:03d}")

        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()

        app = create_app()
        srv = uvicorn.Server(
            uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
        )
        thread = threading.Thread(target=srv.run, daemon=True)
        thread.start()
        time.sleep(0.6)

        try:
            with sync_playwright() as p:
                targets = [("chromium", None)]
                try:
                    edge = p.chromium.launch(channel="msedge", headless=True)
                    edge.close()
                    targets.append(("msedge", "msedge"))
                except Exception:
                    pass

                for label, channel in targets:
                    browser = p.chromium.launch(
                        **(
                            {"channel": channel, "headless": True}
                            if channel
                            else {"headless": True}
                        )
                    )
                    try:
                        context = browser.new_context(
                            viewport={"width": 1440, "height": 900}
                        )
                        page = context.new_page()
                        page.set_extra_http_headers(
                            {
                                "Authorization": "Bearer cleanroom-test",
                                "X-User-Role": "editor",
                            }
                        )
                        preview_statuses: dict[int, int] = {}
                        cache_only_count = 0
                        fallback_webp_count = 0
                        preview_urls = 0

                        def on_response(resp):
                            nonlocal cache_only_count, fallback_webp_count, preview_urls
                            if "/api/media-preview" not in resp.url:
                                return
                            preview_urls += 1
                            preview_statuses[resp.status] = (
                                preview_statuses.get(resp.status, 0) + 1
                            )
                            q = parse_qs(urlsplit(resp.url).query)
                            if "cache_only" in q:
                                cache_only_count += 1
                            if q.get("fallback") == ["webp"]:
                                fallback_webp_count += 1

                        page.on("response", on_response)
                        t_goto = time.perf_counter()
                        page.goto(
                            f"http://127.0.0.1:{port}/static/asset-manager.html?embedded=1&vault=1"
                        )
                        page.wait_for_selector(".registry-card img", timeout=15000)
                        t_mount = time.perf_counter()

                        missing_src_during_load = page.evaluate(
                            "() => [...document.querySelectorAll('.registry-card img')].filter(img => !img.getAttribute('src')).length"
                        )

                        page.wait_for_function(
                            """() => {
                                const imgs = [...document.querySelectorAll('.registry-card img')];
                                return imgs.length >= 20 && imgs.every(img => {
                                    const rect = img.getBoundingClientRect();
                                    if (rect.top > window.innerHeight + 96) return true;
                                    return img.complete && img.naturalWidth > 0;
                                });
                            }""",
                            timeout=15000,
                        )
                        t_ready = time.perf_counter()

                        visible_stats = page.evaluate(
                            """() => {
                                const imgs = [...document.querySelectorAll('.registry-card img')];
                                const missingSrc = imgs.filter(img => !img.getAttribute('src')).length;
                                const loaded = imgs.filter(img => img.dataset.registryPreviewLoaded === 'true').length;
                                const jxlStorage = sessionStorage.getItem('gw.client_jxl_support.v1');
                                return { total: imgs.length, missingSrc, loaded, jxlStorage };
                            }"""
                        )

                        # 切换布局再切回：验证会话热集合 0 请求直出
                        before_revisit = preview_urls
                        page.click('[data-registry-layout="list"]')
                        page.wait_for_selector(".registry-list-row", timeout=5000)
                        page.click('[data-registry-layout="grid"]')
                        page.wait_for_selector(".registry-card img", timeout=5000)
                        revisit_stats = page.evaluate(
                            """() => {
                                const imgs = [...document.querySelectorAll('.registry-card img')];
                                return {
                                    total: imgs.length,
                                    warmDirect: imgs.filter(i => (i.getAttribute('src') || '').startsWith('/api/media-preview?') && i.dataset.registryPreviewLoaded === 'true' && !i.hasAttribute('data-registry-preview-src')).length,
                                };
                            }"""
                        )
                        revisit_requests = preview_urls - before_revisit

                        results["browsers"][label] = {
                            "e2e_goto_to_visible_ready_ms": round(
                                (t_ready - t_goto) * 1000, 1
                            ),
                            "cards_mount_to_visible_ready_ms": round(
                                (t_ready - t_mount) * 1000, 1
                            ),
                            "missing_src_during_load": missing_src_during_load,
                            "missing_src_after_ready": visible_stats["missingSrc"],
                            "preview_requests": preview_urls,
                            "preview_statuses": preview_statuses,
                            "cache_only_requests": cache_only_count,
                            "fallback_webp_requests": fallback_webp_count,
                            "session_storage_jxl": visible_stats["jxlStorage"],
                            "visible_loaded_count": visible_stats["loaded"],
                            "revisit_network_requests": revisit_requests,
                            "revisit_warm_direct_count": revisit_stats["warmDirect"],
                        }
                    finally:
                        browser.close()
        finally:
            srv.should_exit = True
            thread.join(timeout=3)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(
        json.dumps(results, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    return results


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--repo-root",
        default=".",
        help="目标代码仓/worktree 根目录",
    )
    parser.add_argument(
        "--out",
        default="qa-evidence/QIN-711/browser-evidence.json",
        help="证据 JSON 输出相对路径",
    )
    args = parser.parse_args()
    repo_root = Path(args.repo_root).resolve()
    output_path = Path(args.out)
    summary = run_verification(repo_root, output_path)
    print(json.dumps(summary, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
