"""Playwright 启动辅助。

环境不能创建浏览器驱动管道时，按失败关闭原则显式跳过，
不把环境限制记成产品通过，也不把产品断言失败改写成跳过。

浏览器通道选择（QIN-700/#910）：launch_chromium 优先系统 Chrome 通道，
缺失时显式回退 Playwright 自带内核；GW_PLAYWRIGHT_CHANNEL 环境变量可显式
指定通道（"bundled" 表示自带内核），设置后不再自动回退。
"""

import os
import shutil
from pathlib import Path

import pytest


def _system_chrome_candidates():
    """系统 Chrome 通道的已知安装位置（跨平台粗探测）。"""
    candidates = [
        "/opt/google/chrome/chrome",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ]
    for base in (
        os.environ.get("PROGRAMFILES"),
        os.environ.get("PROGRAMFILES(X86)"),
        os.environ.get("LOCALAPPDATA"),
    ):
        if base:
            candidates.append(
                str(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")
            )
    return candidates


def system_chrome_available() -> bool:
    """系统 Chrome 通道二进制是否存在（channel="chrome" 只认系统安装位置）。"""
    if any(Path(path).exists() for path in _system_chrome_candidates()):
        return True
    return bool(shutil.which("google-chrome") or shutil.which("chrome"))


def bundled_chromium_available() -> bool:
    """Playwright 自带内核是否已安装（PLAYWRIGHT_BROWSERS_PATH 或默认缓存目录）。

    版本与 Playwright 不匹配时启动仍会失败，由调用方按失败关闭原则显式
    skip；这里只做粗粒度可用性探测，供模块级 skipif 使用。
    """
    raw = os.environ.get("PLAYWRIGHT_BROWSERS_PATH", "").strip()
    bases = [Path(item) for item in raw.split(os.pathsep) if item and item != "0"]
    if not bases:
        bases = [Path.home() / ".cache" / "ms-playwright"]
    return any(base.is_dir() and any(base.glob("chromium*")) for base in bases)


def browser_channel_available() -> bool:
    """是否存在至少一个可尝试的浏览器通道（系统 Chrome 或自带内核）。"""
    return system_chrome_available() or bundled_chromium_available()


def launch_chromium(playwright, *, headless: bool = True, **kwargs):
    """启动 Chromium：优先系统 Chrome 通道，缺失时回退 Playwright 自带内核。

    原因（QIN-700/#910）：共享测试宿主常无系统 Google Chrome
    （channel="chrome" 指向 /opt/google/chrome/chrome，安装需 root，
    `playwright install chrome` 在无 root 宿主失败）；自带内核是 Playwright
    官方 Chromium 构建，`python -m playwright install chromium` 用户级即可
    安装，对这些契约断言功能等价。GW_PLAYWRIGHT_CHANNEL 设置后（如 "chrome"、
    "msedge"；"bundled" 表示自带内核）按指定通道启动且不再自动回退，便于在
    指定通道上复现渠道特有问题。
    两通道都启动失败时抛出最后一次异常，由调用方按失败关闭原则显式 skip
    或让测试失败。
    """
    channel = os.environ.get("GW_PLAYWRIGHT_CHANNEL", "").strip()
    if channel:
        if channel.lower() in {"bundled", "chromium"}:
            return playwright.chromium.launch(headless=headless, **kwargs)
        return playwright.chromium.launch(
            channel=channel, headless=headless, **kwargs
        )
    try:
        return playwright.chromium.launch(
            channel="chrome", headless=headless, **kwargs
        )
    except Exception:
        # Chrome 通道缺失或不可用：回退自带内核；若同样失败则抛出该错误。
        return playwright.chromium.launch(headless=headless, **kwargs)


class PlaywrightSession:
    """保持 Playwright 原有上下文管理，只拦截驱动管道权限错误。"""

    def __init__(self, browser_api):
        self._browser_api = browser_api
        self._manager = None

    def __enter__(self):
        self._manager = self._browser_api.sync_playwright()
        try:
            playwright = self._manager.__enter__()
            self._patch_chromium_launch(playwright.chromium)
            return playwright
        except PermissionError as exc:
            pytest.skip(f"Playwright 驱动管道不可用，浏览器证据未取得：{exc}")
        except OSError as exc:
            if getattr(exc, "winerror", None) == 5:
                pytest.skip(f"Playwright 驱动管道不可用，浏览器证据未取得：{exc}")
            raise

    @staticmethod
    def _patch_chromium_launch(chromium):
        orig_launch = chromium.launch
        orig_launch_persistent = chromium.launch_persistent_context

        def _wrap_args(kwargs):
            disable_flag = "--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill"
            args = list(kwargs.get("args") or [])
            if not any(disable_flag in arg for arg in args):
                args.append(disable_flag)
            kwargs["args"] = args
            return kwargs

        def _safe_launch(*args, **kwargs):
            return orig_launch(*args, **_wrap_args(kwargs))

        def _safe_launch_persistent(*args, **kwargs):
            return orig_launch_persistent(*args, **_wrap_args(kwargs))

        chromium.launch = _safe_launch
        chromium.launch_persistent_context = _safe_launch_persistent

    def __exit__(self, exc_type, exc, traceback):
        if self._manager is None:
            return False
        return self._manager.__exit__(exc_type, exc, traceback)


def open_playwright(browser_api):
    """返回可直接用于 with 的 Playwright 会话。"""
    return PlaywrightSession(browser_api)
