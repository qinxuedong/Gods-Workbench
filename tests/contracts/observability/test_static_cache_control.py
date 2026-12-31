"""QIN-752：/static 静态资源 Cache-Control 与 304 条件协商契约。"""

from __future__ import annotations

import os
from pathlib import Path

from fastapi.testclient import TestClient

_REPO_ROOT = Path(__file__).resolve().parents[3]
_REAL_STATIC_DIR = _REPO_ROOT / "web"
_REAL_EPISODE_PIPELINE = _REAL_STATIC_DIR / "js" / "modules" / "episode-pipeline.js"


def _write_static_tree(static_dir: Path, files: dict[str, bytes]) -> None:
    for relative, content in files.items():
        target = static_dir / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)


def test_qin752_static_code_assets_return_no_cache_header() -> None:
    """AC1：真实 /static 前端代码资源返回 no-cache，二进制资源与既有策略不受影响。"""
    from gw.api.app import create_app

    app = create_app()
    with TestClient(app) as client:
        for path in (
            "/static/js/modules/episode-pipeline.js",
            "/static/css/base/hardware-tokens.css",
            "/static/pages/index.html",
        ):
            response = client.get(path)
            assert response.status_code == 200, path
            assert response.headers.get("cache-control") == "no-cache", path

        binary = client.head("/static/vendor/luts/default-preview.png")
        assert binary.status_code == 200
        assert binary.headers.get("cache-control") != "no-cache"

        # 已显式声明 Cache-Control 的分享页响应必须保持原策略。
        share = client.get("/share/qin-752-probe")
        assert share.status_code == 200
        assert share.headers.get("cache-control") == "private, no-store"


def test_qin752_mjs_static_asset_also_revalidates(monkeypatch, tmp_path) -> None:
    """AC1：.mjs 模块资源同样补充 Cache-Control: no-cache。"""
    from gw.api import app as app_module

    static_dir = tmp_path / "web"
    _write_static_tree(static_dir, {"js/modules/worker.mjs": b"export const version = 1;\n"})
    monkeypatch.setattr(app_module, "STATIC_DIR", static_dir)

    app = app_module.create_app()
    with TestClient(app) as client:
        response = client.get("/static/js/modules/worker.mjs")
        assert response.status_code == 200
        assert response.headers.get("cache-control") == "no-cache"


def test_qin752_conditional_request_returns_304_then_new_etag_after_change(
    monkeypatch, tmp_path
) -> None:
    """AC2：携带匹配 ETag 返回 304（仍带 no-cache）；文件升级后 ETag 变化并返回新内容。"""
    from gw.api import app as app_module

    static_dir = tmp_path / "web"
    original = _REAL_EPISODE_PIPELINE.read_bytes()
    target = static_dir / "js" / "modules" / "episode-pipeline.js"
    _write_static_tree(static_dir, {target.relative_to(static_dir).as_posix(): original})
    monkeypatch.setattr(app_module, "STATIC_DIR", static_dir)

    app = app_module.create_app()
    with TestClient(app) as client:
        path = "/static/js/modules/episode-pipeline.js"

        first = client.get(path)
        assert first.status_code == 200
        assert first.headers.get("cache-control") == "no-cache"
        first_etag = first.headers.get("etag")
        assert first_etag
        assert first.content == original

        cached = client.get(path, headers={"If-None-Match": first_etag})
        assert cached.status_code == 304
        assert cached.headers.get("cache-control") == "no-cache"
        assert cached.content == b""

        upgraded = original + b"\n// qin-752 upgraded\n"
        target.write_bytes(upgraded)
        stat = target.stat()
        os.utime(target, (stat.st_atime, stat.st_mtime + 2))

        refreshed = client.get(path, headers={"If-None-Match": first_etag})
        assert refreshed.status_code == 200
        assert refreshed.headers.get("cache-control") == "no-cache"
        assert refreshed.headers.get("etag") != first_etag
        assert refreshed.content == upgraded
