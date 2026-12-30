"""Pytest 全局配置与夹具。

包含：
1. 沙箱环境下的 StrEnum 垫片与 agent 集成参数支持；
2. 应用导入期与用例隔离数据环境；
3. 全局 session 级夹具：repo_root, fixtures_dir, client。
"""

from __future__ import annotations

import contextlib
import importlib.util
import os
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
with contextlib.suppress(ImportError):
    import str_enum_compat  # noqa: E402,F401

os.environ.setdefault("GW_DISABLE_AGENT_INTEGRATION", "1")

# tests 不是包。浏览器测试需要按稳定模块名复用 Playwright 启动辅助。
_PLAYWRIGHT_SUPPORT = Path(__file__).resolve().parent / "e2e" / "playwright_support.py"
if _PLAYWRIGHT_SUPPORT.is_file() and "playwright_support" not in sys.modules:
    _support_spec = importlib.util.spec_from_file_location(
        "playwright_support", _PLAYWRIGHT_SUPPORT
    )
    _support_module = importlib.util.module_from_spec(_support_spec)
    sys.modules["playwright_support"] = _support_module
    _support_spec.loader.exec_module(_support_module)
from fastapi.testclient import TestClient  # noqa: E402  # 须在测试环境初始化后导入

# 应用模块被收集期直接导入时，先设置非生产临时运行态；用例内再切换到独立 tmp_path。
# 多进程并行（pytest-xdist）下按 worker 隔离收集期目录，避免跨进程争用。
_XDIST_WORKER = os.environ.get("PYTEST_XDIST_WORKER") or "main"
_BOOTSTRAP_RUNTIME = Path(tempfile.gettempdir()) / f"gw-pytest-bootstrap-{_XDIST_WORKER}"
os.environ.setdefault("GW_RUNTIME_MODE", "test")
os.environ.setdefault("GW_DATA_DIR", str(_BOOTSTRAP_RUNTIME / "data"))
os.environ.setdefault(
    "GW_LOCAL_AUTH_DB", str(_BOOTSTRAP_RUNTIME / "auth" / "auth.sqlite3")
)
os.environ.setdefault("GW_VIDEO_DATA_DIR", str(_BOOTSTRAP_RUNTIME / "video"))

# 确保仓库根目录在 Python 模块解析路径中
REPO_ROOT = Path(__file__).resolve().parent.parent
SRC_PATH = REPO_ROOT
if str(SRC_PATH) not in sys.path:
    sys.path.insert(0, str(SRC_PATH))
from gw.api import routes_asset_registry, routes_projects  # noqa: E402  # 须在 sys.path 注入后导入
from gw.projects_hub import service as projects_service_module  # noqa: E402  # 须在 sys.path 注入后导入
from gw.projects_hub.service import ProjectsService  # noqa: E402  # 须在 sys.path 注入后导入


@pytest.fixture(autouse=True)
def isolated_data_dir(tmp_path, monkeypatch):
    """Phase 12：把落盘数据根目录隔离到每个用例的临时目录。

    生产代码自 Phase 12 起把素材库/注册表等状态落到单实例 JSON；
    若用例共用真实数据目录，用例之间会互相污染且无法重放。
    本夹具确保每个用例拥有独立数据目录，且**默认不配置**本机文件允许根目录
    （未配置即禁止本机文件访问，符合失败关闭口径）。
    """
    monkeypatch.setenv("GW_RUNTIME_MODE", "test")
    # Playwright 的 wait_for_function 仅在测试态需要 eval；生产策略会拒绝此开关。
    monkeypatch.setenv("GW_TEST_ALLOW_CSP_UNSAFE_EVAL", "1")
    # 大多数历史契约用例依赖显式开发认证；默认本地账户的行为由认证专用用例在清空环境后验证。
    monkeypatch.setenv("GW_AUTH_MODE", "local")
    monkeypatch.setenv("GW_DATA_DIR", str(tmp_path / "gw-data"))
    monkeypatch.setenv("GW_LOCAL_AUTH_DB", str(tmp_path / "gw-auth" / "auth.sqlite3"))
    monkeypatch.setenv("GW_VIDEO_DATA_DIR", str(tmp_path / "gw-video"))
    monkeypatch.delenv("GW_ALLOWED_ROOTS", raising=False)

    # HTTP契约用例显式注入内存黄金夹具；生产单例始终指向真实持久快照。
    memory_projects_service = ProjectsService(seed_golden_fixture=True)
    monkeypatch.setattr(
        projects_service_module, "default_projects_service", memory_projects_service
    )
    monkeypatch.setattr(
        routes_projects, "default_projects_service", memory_projects_service
    )
    monkeypatch.setattr(
        routes_asset_registry, "default_projects_service", memory_projects_service
    )
    from gw.video_tasks import service as video_service_module

    monkeypatch.setattr(
        video_service_module, "default_projects_service", memory_projects_service
    )

    # 生产画布使用惰性持久单例；旧 HTTP 契约显式注入每例内存黄金夹具。
    from gw.api import routes_canvas_closure, routes_god_canvas, routes_observability
    from gw.canvas_closure import service as closure_service_module
    from gw.god_canvas import service as canvas_service_module
    from gw.observability import service as observability_service_module

    memory_canvas_service = canvas_service_module.GodCanvasService(
        seed_golden_fixture=True
    )
    monkeypatch.setattr(
        canvas_service_module, "default_god_canvas_service", memory_canvas_service
    )
    monkeypatch.setattr(
        canvas_service_module, "default_canvas_service", memory_canvas_service
    )
    monkeypatch.setattr(
        routes_god_canvas, "default_god_canvas_service", memory_canvas_service
    )
    monkeypatch.setattr(
        video_service_module, "default_god_canvas_service", memory_canvas_service
    )
    monkeypatch.setattr(
        closure_service_module, "default_god_canvas_service", memory_canvas_service
    )
    monkeypatch.setattr(
        closure_service_module.default_canvas_closure_service,
        "_canvas_service",
        memory_canvas_service,
    )
    monkeypatch.setattr(
        routes_canvas_closure.closure, "_canvas_service", memory_canvas_service
    )
    monkeypatch.setattr(
        observability_service_module,
        "default_god_canvas_service",
        memory_canvas_service,
    )
    monkeypatch.setattr(
        observability_service_module.default_observability_service,
        "_canvas",
        memory_canvas_service,
    )
    monkeypatch.setattr(
        routes_observability.default_observability_service,
        "_canvas",
        memory_canvas_service,
    )

    # 视频任务有独立持久化根目录；用例间显式换库，不能通过改写/清空生产 ACL 来消除串扰。
    from gw.video_tasks import service as video_service_module

    previous_service = video_service_module._default_service
    video_service_module._default_service = None
    if previous_service is not None:
        previous_service.executor.shutdown(wait=False, cancel_futures=True)
    try:
        yield
    finally:
        active_service = video_service_module._default_service
        video_service_module._default_service = None
        if active_service is not None:
            active_service.executor.shutdown(wait=False, cancel_futures=True)


@pytest.fixture(scope="session")
def repo_root() -> Path:
    """返回仓库根目录路径。"""
    return REPO_ROOT


@pytest.fixture(scope="session")
def fixtures_dir(repo_root: Path) -> Path:
    """返回黄金夹具目录路径。"""
    return repo_root / "docs" / "fixtures"


@pytest.fixture(scope="session")
def client() -> TestClient:
    """返回 FastAPI 测试客户端。"""
    from gw.api.app import app

    return TestClient(app)


def pytest_configure(config):
    """注册本仓库使用的测试 marker（QIN-700/#910 选择器治理）。"""
    config.addinivalue_line(
        "markers",
        "browser: 需要真实浏览器（Playwright/Chromium）的用例，-m 'not browser' 可排除",
    )
    config.addinivalue_line(
        "markers",
        "host_sensitive: 计时断言受宿主负载影响，不纳入共享宿主门禁",
    )
