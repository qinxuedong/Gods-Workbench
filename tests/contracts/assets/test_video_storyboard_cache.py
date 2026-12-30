"""QIN-510 视频分镜缩略图：预生成、缓存复用、元数据回写与删除联动。

真实验收口径：合成视频 + ffmpeg 真抽帧；未安装 ffmpeg 时跳过，不声称通过。
"""

import io
import json
import os
import shutil
import subprocess
import warnings
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core import storage
from gw.media import repository as media_repo

AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}


def _require_ffmpeg() -> str:
    ffmpeg, ffprobe = shutil.which("ffmpeg"), shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("未安装 ffmpeg/ffprobe；此环境不能声称真实分镜验收通过")
    return ffmpeg


def _make_video(
    root: Path, name: str, *, seconds: int = 4, color: str = "red", size: str = "96x72"
) -> Path:
    target = root / name
    subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [
            _require_ffmpeg(),
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            f"color=c={color}:s={size}:r=10",
            "-t",
            str(seconds),
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(target),
        ],
        check=True,
        capture_output=True,
        timeout=60,
    )
    return target


def _make_image(root: Path, name: str) -> Path:
    from PIL import Image

    target = root / name
    Image.new("RGB", (64, 48), (30, 60, 90)).save(target)
    return target


def _segments() -> list[dict]:
    return [
        {"start_sec": 0, "end_sec": 1.5, "summary": "开场"},
        {"start_sec": 1.5, "end_sec": 3.0, "summary": "主体"},
    ]


def _register(
    client: TestClient,
    root: Path,
    source: Path,
    *,
    name: str = "视频素材",
    kind: str = "video",
    segments: bool = True,
) -> str:
    item: dict = {"name": name, "kind": kind}
    if segments:
        item["video_segments"] = _segments()
    created = client.post(
        "/api/asset-registry/assets/import", headers=AUTH, json={"items": [item]}
    )
    assert created.status_code == 200, created.text
    asset_id = created.json()["asset_ids"][0]
    patched = client.patch(
        "/api/asset-registry/assets/" + asset_id,
        headers=AUTH,
        json={
            "display_path": source.name,
            "root_id": storage.root_identity_id(root.resolve()),
            "expected_version": client.get("/api/asset-registry/status", headers=AUTH).json()["revision"],
        },
    )
    assert patched.status_code == 200, patched.text
    return asset_id


def _data_root() -> Path:
    return Path(os.environ["GW_DATA_DIR"])


def _asset(client: TestClient, asset_id: str) -> dict:
    response = client.get("/api/asset-registry/assets/" + asset_id, headers=AUTH)
    assert response.status_code == 200, response.text
    return response.json()["asset"]


def _features(client: TestClient) -> dict:
    response = client.get("/api/asset-registry", headers=AUTH)
    assert response.status_code == 200, response.text
    return response.json()["features"]


def _generate(client: TestClient, asset_ids: list[str]) -> dict:
    submitted = client.post(
        "/api/asset-thumbnails/generate-storyboards",
        headers=AUTH,
        json={"asset_ids": asset_ids},
    )
    assert submitted.status_code == 202, submitted.text
    body = submitted.json()
    assert body["job_id"].startswith("sjob_")
    assert body["poll_hint"].endswith(body["job_id"])
    job = client.get(body["poll_hint"], headers=AUTH)
    assert job.status_code == 200, job.text
    return job.json()


def test_cached_only_storyboard_probe_is_read_only(tmp_path, monkeypatch):
    """QIN-684：只读探测命中/未命中都不启动媒体进程或写回状态。"""
    from PIL import Image

    from gw.asset_registry import media_probe

    root = tmp_path / "media"
    root.mkdir()
    source = root / "clip.mp4"
    source.write_bytes(b"registered video fixture")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))

    with TestClient(create_app()) as client:
        asset_id = _register(client, root, source, segments=False)
        path = f"/api/asset-registry/assets/{asset_id}/video/storyboard"
        cache_relative = media_probe.storyboard_image_relative(
            asset_id, None, cache_root=media_repo.cache_root_relative()
        )
        image_path = _data_root() / cache_relative
        cache_directory = image_path.parent
        assert not cache_directory.exists()

        def forbidden_process(*args, **kwargs):
            pytest.fail("cached_only 不得运行 ffprobe/ffmpeg")

        monkeypatch.setattr(media_probe, "_ffmpeg", forbidden_process)
        monkeypatch.setattr(media_probe, "_run", forbidden_process)
        monkeypatch.setattr(media_probe, 'probe', forbidden_process)

        before_asset = _asset(client, asset_id)
        missing = client.get(
            path, params={"cached_only": "1"}, headers=AUTH
        )
        assert missing.status_code == 200, missing.text
        assert missing.json()["image"] is None
        assert missing.json()["cached"] is False
        assert missing.json()["image_status"] == "missing"
        assert not cache_directory.exists(), "未命中不得创建缓存目录"
        assert _asset(client, asset_id) == before_asset
        assert _features(client)["video_storyboard"] is False

        cache_directory.mkdir(parents=True)
        Image.new("RGB", (90, 60), (45, 70, 90)).save(image_path)
        image_mtime = image_path.stat().st_mtime_ns
        cached = client.get(path, params={"cached_only": "true"}, headers=AUTH)
        assert cached.status_code == 200, cached.text
        payload = cached.json()
        assert payload["image"] == cache_relative
        assert payload["cached"] is True
        assert payload["image_status"] == "cached"
        assert (payload["image_width"], payload["image_height"]) == (90, 60)
        assert (payload["tile_width"], payload["tile_height"]) == (30, 20)
        assert image_path.stat().st_mtime_ns == image_mtime
        assert _asset(client, asset_id) == before_asset
        assert _features(client)["video_storyboard"] is False


def test_generation_writes_back_real_segment_thumbnails(tmp_path, monkeypatch):
    """AC1/AC5：分镜生成后每段缩略图都是真实存在文件，任务回报真实计数。"""
    root = tmp_path / "media"
    root.mkdir()
    source = _make_video(root, "clip.mp4", seconds=4)
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        asset_id = _register(client, root, source)
        job = _generate(client, [asset_id])

        assert job["status"] == "succeeded"
        assert job["progress"] == {"processed": 1, "total": 1}
        assert job["result"]["generated"] == 1
        assert job["result"]["cached"] == 0
        assert job["result"]["failed"] == 0

        segments = _asset(client, asset_id)["metadata"]["video_segments"]
        assert len(segments) == 2
        # 缓存位置沿用 cache_folder 口径（与图片缩略图同一套位置语义）。
        prefix = media_repo.cache_root_relative() + "/storyboards/" + asset_id + "/"
        for segment in segments:
            thumb = segment.get("thumbnail")
            assert thumb, segment
            assert thumb.startswith(prefix), thumb
            assert (_data_root() / thumb).is_file(), thumb
        assert segments[0]["thumbnail"] != segments[1]["thumbnail"]
        assert _features(client)["video_storyboard"] is True


def test_storyboard_reuses_composed_image_and_drops_intermediate_frames(
    tmp_path, monkeypatch
):
    """AC2：九宫格命中合成缓存；中间帧合成后即删除，不占磁盘也不重复抽帧。"""
    root = tmp_path / "media"
    root.mkdir()
    source = _make_video(root, "clip.mp4", seconds=4)
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        asset_id = _register(client, root, source, segments=False)
        path = f"/api/asset-registry/assets/{asset_id}/video/storyboard"

        first = client.get(path, headers=AUTH).json()
        assert first["count"] == 9
        # 只回合成单图；9 张中间帧是合成输入，合成成功后立即删除。
        assert first["frames"] == []
        assert first["frames_removed"] == 9
        image = _data_root() / first["image"]
        assert image.is_file()
        assert [p.name for p in image.parent.iterdir()] == ["storyboard.jpg"]

        stamp = image.stat().st_mtime_ns
        second = client.get(path, headers=AUTH).json()
        assert second["image_status"] == "cached"
        assert second["generated"] == 0
        assert second["cached"] == second["count"]
        assert second["frames_removed"] == 0
        assert image.stat().st_mtime_ns == stamp


def test_storyboard_is_one_natural_3x3_image(tmp_path, monkeypatch):
    """九宫格按素材原画幅正常拼接成单图；片段缩略图引用的帧保留，其余中间帧删除。"""
    from PIL import Image

    root = tmp_path / "media"
    root.mkdir()
    source = _make_video(root, "clip.mp4", seconds=4)
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        asset_id = _register(client, root, source)
        _generate(client, [asset_id])
        payload = client.get(
            f"/api/asset-registry/assets/{asset_id}/video/storyboard", headers=AUTH
        ).json()

        image_path = _data_root() / payload["image"]
        assert image_path.is_file(), payload["image"]
        assert image_path.name == "storyboard.jpg"
        with Image.open(image_path) as composed:
            # 源帧 96×72，单格宽不超过 720 且不放大：3×3 自然拼接即 288×216。
            assert composed.size == (288, 216)
            assert payload["image_width"] == 288
            assert payload["image_height"] == 216
            assert payload["tile_width"] == 96
            assert payload["tile_height"] == 72
        assert payload["frames"] == []
        # 目录里只剩合成图与被 video_segments[].thumbnail 引用的帧。
        segments = _asset(client, asset_id)["metadata"]["video_segments"]
        referenced = {Path(segment["thumbnail"]).name for segment in segments}
        assert {p.name for p in image_path.parent.iterdir()} == referenced | {
            "storyboard.jpg"
        }

        stamp = image_path.stat().st_mtime_ns
        again = client.get(
            f"/api/asset-registry/assets/{asset_id}/video/storyboard", headers=AUTH
        ).json()
        assert again["image_status"] == "cached"
        assert image_path.stat().st_mtime_ns == stamp


def test_portrait_video_keeps_its_own_aspect(tmp_path, monkeypatch):
    """竖屏素材按自身画幅拼图（不补边、不拉伸）；适配 16:9 小窗是前端的职责。"""
    from PIL import Image

    root = tmp_path / "media"
    root.mkdir()
    source = _make_video(root, "portrait.mp4", seconds=3, size="72x96")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        asset_id = _register(client, root, source, segments=False)
        payload = client.get(
            f"/api/asset-registry/assets/{asset_id}/video/storyboard", headers=AUTH
        ).json()

        with Image.open(_data_root() / payload["image"]) as composed:
            # 源帧 72×96（竖屏），3×3 自然拼接即 216×288，画幅随素材走。
            assert composed.size == (216, 288)
            assert composed.width / composed.height < 1
            rgb = composed.convert("RGB")
            # 左上角就是第 1 帧内容，没有补边黑条。
            assert rgb.getpixel((6, 6))[0] > 200


def test_non_video_fails_closed_without_fake_thumbnail(tmp_path, monkeypatch):
    """AC3：非视频素材失败关闭，返回明确错误码且元数据保持原值。"""
    root = tmp_path / "media"
    root.mkdir()
    image = _make_image(root, "poster.png")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        asset_id = _register(client, root, image, name="海报", kind="image")
        response = client.post(
            "/api/asset-thumbnails/generate-storyboards",
            headers=AUTH,
            json={"asset_ids": [asset_id]},
        )
        assert response.status_code == 503, response.text
        assert response.json()["detail"]["code"] == "MEDIA_NOT_AVAILABLE"

        segments = _asset(client, asset_id)["metadata"]["video_segments"]
        assert all(segment.get("thumbnail") is None for segment in segments)
        assert _features(client)["video_storyboard"] is False


def test_batch_reports_real_counts_and_keeps_failures_isolated(tmp_path, monkeypatch):
    """AC5：批量逐项计数，单项失败不中断整批也不写假路径。"""
    root = tmp_path / "media"
    root.mkdir()
    first = _make_video(root, "a.mp4", seconds=3, color="green")
    second = _make_video(root, "b.mp4", seconds=3, color="blue")
    poster = _make_image(root, "poster.png")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        ids = [
            _register(client, root, first, name="A"),
            _register(client, root, second, name="B"),
            _register(client, root, poster, name="P", kind="image"),
        ]
        job = _generate(client, ids)
        result = job["result"]
        assert job["progress"] == {"processed": 3, "total": 3}
        assert (result["generated"], result["cached"], result["failed"]) == (2, 0, 1)
        assert result["data_status"] == "partial"
        assert result["data_gaps"] == ["storyboard_failures_present"]
        failed = [item for item in result["items"] if item["status"] == "failed"]
        assert [item["error"]["code"] for item in failed] == ["MEDIA_NOT_AVAILABLE"]

        again = _generate(client, ids)["result"]
        assert (again["generated"], again["cached"], again["failed"]) == (0, 2, 1)


def test_delete_clears_metadata_files_and_feature_then_regenerates(tmp_path, monkeypatch):
    """AC4/AC6：删除后字段清空、文件消失、开关回假；再次生成可恢复。"""
    root = tmp_path / "media"
    root.mkdir()
    source = _make_video(root, "clip.mp4", seconds=4)
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    with TestClient(create_app()) as client:
        asset_id = _register(client, root, source)
        _generate(client, [asset_id])
        thumbnails = [
            segment["thumbnail"]
            for segment in _asset(client, asset_id)["metadata"]["video_segments"]
        ]
        assert all((_data_root() / thumb).is_file() for thumb in thumbnails)

        removed = client.post(
            "/api/asset-thumbnails/delete-storyboards",
            headers=AUTH,
            json={"asset_ids": [asset_id]},
        )
        assert removed.status_code == 200, removed.text
        body = removed.json()
        assert body["removed"] >= len(thumbnails)
        assert body["metadata_cleared"] == 1
        assert all(not (_data_root() / thumb).is_file() for thumb in thumbnails)
        segments = _asset(client, asset_id)["metadata"]["video_segments"]
        assert all(segment.get("thumbnail") is None for segment in segments)
        assert _features(client)["video_storyboard"] is False

        restored = _generate(client, [asset_id])
        assert restored["status"] == "succeeded"
        assert restored["result"]["generated"] == 1
        segments = _asset(client, asset_id)["metadata"]["video_segments"]
        assert all((_data_root() / segment["thumbnail"]).is_file() for segment in segments)
        assert _features(client)["video_storyboard"] is True


@pytest.fixture(scope="module")
def storyboard_browser():
    """真实 Chromium，覆盖资产库选择与详情栏折叠/展开入口。"""
    from playwright_support import launch_chromium, open_playwright

    browser_api = pytest.importorskip("playwright.sync_api")
    with open_playwright(browser_api) as playwright:
        instance = launch_chromium(playwright)
        try:
            yield instance
        finally:
            instance.close()


def _storyboard_test_png() -> bytes:
    from PIL import Image, ImageDraw

    image = Image.new("RGB", (90, 90), "#111512")
    draw = ImageDraw.Draw(image)
    colors = ["#d84b4b", "#e88c34", "#ddcc40", "#5d9b4a", "#3f9f9f", "#4e6ac2", "#8050aa", "#ca64a3", "#e6e6e6"]
    for index, color in enumerate(colors):
        x, y = (index % 3) * 30, (index // 3) * 30
        draw.rectangle((x, y, x + 29, y + 29), fill=color)
    output = io.BytesIO()
    image.save(output, format="PNG")
    return output.getvalue()


def _serve_storyboard_browser_request(client, route, image_path, image_png, reads, generation_posts):
    request = route.request
    parsed = urlsplit(request.url)
    if parsed.hostname != "testserver":
        route.abort()
        return
    if parsed.path.startswith("/api/asset-registry/assets/") and parsed.path.endswith("/video/storyboard"):
        storyboard_asset_id = parsed.path.split("/")[-3]
        reads.append({"asset_id": storyboard_asset_id, "query": parse_qs(parsed.query)})
        route.fulfill(
            status=200,
            headers={"content-type": "application/json"},
            body=json.dumps({"image": image_path, "image_status": "cached", "cached": 9}),
        )
        return
    if parsed.path == "/api/download-output" or parsed.path == "/api/media-preview":
        route.fulfill(status=200, headers={"content-type": "image/png"}, body=image_png)
        return
    if parsed.path.endswith("/generate-storyboards") and request.method == "POST":
        generation_posts.append(request.post_data or "")
    path = parsed.path + ("?" + parsed.query if parsed.query else "")
    response = client.request(
        request.method,
        path,
        headers=AUTH,
        content=request.post_data,
    )
    route.fulfill(
        status=response.status_code,
        body=response.content,
        headers={"content-type": response.headers.get("content-type", "text/plain")},
    )


@pytest.mark.parametrize("theme", ["dark", "light"])
@pytest.mark.parametrize("width", [724, 900, 1440, 1920])
@pytest.mark.browser
def test_storyboard_hydrates_after_registry_selection_change_and_detail_toggle(
    storyboard_browser, tmp_path, monkeypatch, width, theme
):
    """真实资产管理页：卡片换选与详情栏重绘后均回填缓存九宫格，并记录 hostWidth。"""
    root = tmp_path / "media"
    root.mkdir()
    first_source = root / "first.mp4"
    second_source = root / "second.mp4"
    first_source.write_bytes(b"QIN-684 first browser fixture")
    second_source.write_bytes(b"QIN-684 second browser fixture")
    monkeypatch.setenv("GW_ALLOWED_ROOTS", str(root))
    image_path = "media_output/god-cache/storyboards/qin-684-browser/storyboard.jpg"
    image_png = _storyboard_test_png()
    storyboard_reads = []
    generation_posts = []

    with TestClient(create_app()) as client:
        first_id = _register(client, root, first_source, name="QIN-684 浏览器验证视频 A", segments=False)
        second_id = _register(client, root, second_source, name="QIN-684 浏览器验证视频 B", segments=False)
        items = client.get("/api/asset-registry/assets?limit=100", headers=AUTH)
        assert items.status_code == 200, items.text
        item_ids = {str(item.get("id")) for item in items.json().get("items", [])}
        assert {first_id, second_id} <= item_ids
        first_asset = _asset(client, first_id)
        root_id = first_asset.get("storage_root_id") or first_asset.get("root_id")
        assert root_id

        page = storyboard_browser.new_page(viewport={"width": width, "height": 960})
        page.emulate_media(color_scheme=theme)
        page.add_init_script(
            f"localStorage.setItem('studio_theme', {json.dumps(theme)}); "
            f"localStorage.setItem('theme', {json.dumps(theme)}); "
            "localStorage.setItem('asset_registry_detail_collapsed_v1', 'false');"
        )
        page.add_init_script(
            """Object.defineProperty(window, 'ClipboardItem', {
                configurable: true,
                value: class { constructor(data) { this.data = data; } getType(type) { return Promise.resolve(this.data[type]); } },
            });
            Object.defineProperty(window.navigator, 'clipboard', {
                configurable: true,
                value: {write: async items => {
                    try {
                        const blob = await items[0].getType('image/png');
                        window.__qin684CopiedType = blob.type;
                        window.__qin684CopyCount = (window.__qin684CopyCount || 0) + 1;
                    } catch (error) {
                        window.__qin684ClipboardError = String(error);
                        throw error;
                    }
                }},
            });
            Object.defineProperty(window, 'showSaveFilePicker', {
                configurable: true,
                value: async options => {
                    window.__qin684SaveOptions = options;
                    window.__qin684SaveCount = (window.__qin684SaveCount || 0) + 1;
                    return {createWritable: async () => ({
                        write: async blob => { window.__qin684SavedType = blob.type; },
                        close: async () => {},
                    })};
                },
            });"""
        )
        page.route(
            "**/*",
            lambda route: _serve_storyboard_browser_request(
                client, route, image_path, image_png, storyboard_reads, generation_posts
            ),
        )
        try:
            page.goto("http://testserver/static/pages/assets.html", wait_until="domcontentloaded")
            page.wait_for_function("(t) => document.documentElement.dataset.theme === t", arg=theme, timeout=30000)
            page.wait_for_function(
                "() => { const frame = document.querySelector('#assetVaultFrame'); "
                "return Boolean(frame?.contentWindow?.GWAssetTreeBridge); }",
                timeout=30000,
            )
            child_frame = next(frame for frame in page.frames if "asset-manager.html" in frame.url)
            child_frame.wait_for_function("(t) => document.documentElement.dataset.theme === t", arg=theme, timeout=30000)
            board_id = "library_qin684_browser"
            child_frame.evaluate(
                """async ({boardId, rootId}) => {
                    const app = await import('/static/js/modules/asset-manager.js');
                    await app.gwLoad('organize');
                    app.SYSTEM_ASSET_BOARDS.push({
                        id: boardId, name: 'QIN-684 浏览器验证视频库', icon: 'clapperboard',
                        system: false, preset: 'video', category: 'video', kinds: ['video'],
                        extensions: ['mp4'], sources: [{id: rootId, name: '浏览器测试目录'}],
                        excludedSourceIds: [], automaticHidden: false,
                    });
                    await app.gwCall('organize', 'activateAssetBoard', boardId);
                }""",
                {"boardId": board_id, "rootId": root_id},
            )
            child_frame.wait_for_function(
                "(id) => document.querySelector('#assetManagerRoot')?.classList.contains('asset-manager-root-library') "
                "&& Array.from(document.querySelectorAll('[data-registry-card]')).some(card => card.dataset.registryCard === id) "
                "&& document.querySelector('.registry-detail-panel:not(.is-collapsed)')",
                arg=first_id,
                timeout=30000,
            )
            first_card = child_frame.locator(f'[data-registry-card="{first_id}"]')
            second_card = child_frame.locator(f'[data-registry-card="{second_id}"]')
            first_card.click(timeout=5000)

            def wait_for_grid(asset_id: str) -> None:
                child_frame.wait_for_function(
                    "(id) => { const panel = document.querySelector('.registry-detail-panel'); "
                    "const slot = panel?.querySelector('[data-storyboard-image]'); "
                    "const image = slot?.querySelector('[data-storyboard-grid]'); "
                    "return slot?.dataset.storyboardImage === id && slot.dataset.storyboardState === 'ready' "
                    "&& image?.complete && image.naturalWidth === 90; }",
                    arg=asset_id,
                    timeout=15000,
                )

            wait_for_grid(first_id)
            assert storyboard_reads, "选择资产入口未执行 cached-only 九宫格查询"
            assert all(read["query"].get("cached_only") == ["1"] for read in storyboard_reads)
            assert first_id in {read["asset_id"] for read in storyboard_reads}

            second_card.scroll_into_view_if_needed()
            second_card.click()
            wait_for_grid(second_id)

            child_frame.locator(".registry-detail-panel [data-registry-detail-toggle]").click()
            child_frame.wait_for_selector(".registry-detail-panel.is-collapsed", state="attached", timeout=10000)
            child_frame.locator(".registry-detail-panel.is-collapsed [data-registry-detail-toggle]").click()
            wait_for_grid(second_id)

            metrics = child_frame.evaluate(
                """() => {
                    const root = document.querySelector('#assetManagerRoot');
                    const panel = document.querySelector('.registry-detail-panel');
                    const slot = panel?.querySelector('[data-storyboard-image]');
                    const rect = element => {
                        const box = element?.getBoundingClientRect();
                        return box ? {x: +box.x.toFixed(1), y: +box.y.toFixed(1),
                            width: +box.width.toFixed(1), height: +box.height.toFixed(1)} : null;
                    };
                    return {frameWidth: window.innerWidth,
                        documentWidth: document.documentElement.clientWidth,
                        theme: document.documentElement.dataset.theme,
                        root: rect(root), rootClass: root?.className,
                        rootGrid: root ? getComputedStyle(root).gridTemplateColumns : '',
                        panelGridColumn: panel ? getComputedStyle(panel).gridColumn : '',
                        detailPanel: rect(panel), storyboardSlot: rect(slot),
                        storyboardImageLoaded: (() => { const image = slot?.querySelector('[data-storyboard-grid]');
                            return Boolean(image?.complete && image.naturalWidth === 90); })(),
                        state: slot?.dataset.storyboardState};
                }"""
            )
            host_metrics = page.evaluate(
                """() => {
                    const frame = document.querySelector('#assetVaultFrame');
                    const box = frame?.getBoundingClientRect();
                    return {hostWidth: window.innerWidth,
                        iframeHost: box ? {x:+box.x.toFixed(1), width:+box.width.toFixed(1)} : null};
                }"""
            )
            metrics.update(host_metrics)
            if width == 1440 and theme == "dark":
                page.screenshot(path=str(tmp_path / "qin684-host-1440-dark.png"), full_page=True)
            warnings.warn(
                f"[QIN-684 hostWidth] {theme}@{width} "
                + json.dumps(metrics, ensure_ascii=False),
                stacklevel=1,
            )
            assert metrics["hostWidth"] == width, metrics
            assert metrics["frameWidth"] == metrics["iframeHost"]["width"], metrics
            assert metrics["theme"] == theme, metrics
            assert metrics["detailPanel"]["width"] > 0, metrics
            assert metrics["storyboardSlot"]["width"] > 0, metrics
            if metrics["frameWidth"] > 900:
                assert metrics["detailPanel"]["width"] >= 280, metrics
            assert metrics["storyboardImageLoaded"], metrics
            assert metrics["state"] == "ready", metrics
            assert {first_id, second_id} <= {read["asset_id"] for read in storyboard_reads}
            assert not generation_posts, f"查看已缓存九宫格不应发起生成请求：{generation_posts}"

            expanded_button = child_frame.locator(
                f'.registry-detail-panel [data-detail-video-storyboard-open="{second_id}"]'
            )
            expanded_button.click(timeout=5000)
            expanded = child_frame.locator('[data-video-storyboard-overlay]')
            expanded_image = expanded.locator('[data-storyboard-grid]')
            child_frame.wait_for_function(
                "() => { const image = document.querySelector('[data-video-storyboard-overlay] [data-storyboard-grid]'); "
                "return image?.complete && image.naturalWidth === 90; }",
                timeout=15000,
            )
            expanded_image.click(button="right", position={"x": 20, "y": 20})
            menu = expanded.locator('[data-video-storyboard-context-menu]')
            assert menu.is_visible()
            assert "复制图片" in menu.inner_text()
            assert "Ctrl+C" in menu.inner_text()
            assert "另存为" in menu.inner_text()
            assert "Ctrl+Shift+S" in menu.inner_text()
            menu_metrics = menu.evaluate(
                """element => {
                    const rect = element.getBoundingClientRect();
                    const style = getComputedStyle(element);
                    return {left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom,
                        radius: style.borderRadius, background: style.backgroundColor};
                }"""
            )
            assert menu_metrics["left"] >= 0 and menu_metrics["top"] >= 0, menu_metrics
            assert menu_metrics["right"] <= width and menu_metrics["bottom"] <= 960, menu_metrics
            assert menu_metrics["radius"] != "0px", menu_metrics
            assert menu_metrics["background"] != "rgba(0, 0, 0, 0)", menu_metrics
            if width == 1440 and theme == "dark":
                page.screenshot(path=str(tmp_path / "qin684-storyboard-actions-1440-dark.png"), full_page=True)

            menu.locator('[data-video-storyboard-action="copy"]').click()
            child_frame.wait_for_function(
                "() => window.__qin684CopyCount === 1 || Boolean(window.__qin684ClipboardError)",
                timeout=15000,
            )
            clipboard_state = child_frame.evaluate(
                "() => ({count: window.__qin684CopyCount || 0, type: window.__qin684CopiedType || '', "
                "error: window.__qin684ClipboardError || '', hasItem: typeof ClipboardItem, "
                "menuOpen: Boolean(document.querySelector('[data-video-storyboard-context-menu]')), "
                "sourceAvailable: Boolean(document.querySelector('[data-video-storyboard-overlay] [data-storyboard-grid]')?.src), "
                "writeType: typeof navigator.clipboard.write, "
                "status: document.querySelector('#assetStatus')?.textContent || ''})"
            )
            assert clipboard_state["type"] == "image/png", clipboard_state
            assert clipboard_state["count"] == 1, clipboard_state
            expanded.locator('[data-video-storyboard-close]').focus()
            page.keyboard.press("Control+c")
            child_frame.wait_for_function("() => window.__qin684CopyCount === 2", timeout=15000)

            expanded_image.click(button="right", position={"x": 20, "y": 20})
            menu = expanded.locator('[data-video-storyboard-context-menu]')
            menu.locator('[data-video-storyboard-action="save"]').click()
            child_frame.wait_for_function("() => window.__qin684SaveCount === 1", timeout=15000)
            child_frame.wait_for_function(
                "() => window.__qin684SavedType === 'image/jpeg' || (document.querySelector('#assetStatus')?.textContent || '').includes('九宫格另存失败')",
                timeout=15000,
            )
            first_save_state = child_frame.evaluate(
                "() => ({type: window.__qin684SavedType || '', status: document.querySelector('#assetStatus')?.textContent || ''})"
            )
            assert first_save_state["type"] == "image/jpeg", first_save_state
            save_options = child_frame.evaluate("() => window.__qin684SaveOptions")
            assert save_options["suggestedName"] == f"视频九宫格_{second_id}.jpg", save_options
            assert save_options["types"][0]["accept"]["image/jpeg"][0] == ".jpg", save_options
            expanded.locator('[data-video-storyboard-close]').focus()
            child_frame.evaluate("() => { window.__qin684SavedType = ''; }")
            page.keyboard.press("Control+Shift+s")
            child_frame.wait_for_function("() => window.__qin684SaveCount === 2", timeout=15000)
            child_frame.wait_for_function(
                "() => window.__qin684SavedType === 'image/jpeg' || (document.querySelector('#assetStatus')?.textContent || '').includes('九宫格另存失败')",
                timeout=15000,
            )
            second_save_state = child_frame.evaluate(
                "() => ({type: window.__qin684SavedType || '', status: document.querySelector('#assetStatus')?.textContent || ''})"
            )
            assert second_save_state["type"] == "image/jpeg", second_save_state
        finally:
            page.close()
