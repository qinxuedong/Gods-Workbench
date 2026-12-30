"""管理员服务器目录浏览实例钩子兼容回归测试。"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from gw.api import routes_settings as routes
from gw.api.app import create_app
from gw.core.errors import CleanroomException
from gw.settings.service import StorageSettingsService

ADMIN = {"Authorization": "Bearer browse-hooks-admin", "X-User-Role": "admin"}


def test_directory_browse_honors_instance_and_route_roots_hook(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """实例级 _directory_browse_roots 覆写在直调与真实路由入口均生效。"""
    root = tmp_path.resolve()
    expected = [{"name": str(root), "path": str(root)}]

    svc = StorageSettingsService()
    monkeypatch.setattr(svc, "_directory_browse_roots", lambda: expected)
    direct = svc.browse_directories(None)
    assert direct["path"] is None
    assert direct["parent"] is None
    assert direct["directories"] == expected

    monkeypatch.setattr(routes, "default_storage_settings_service", svc)
    with TestClient(create_app()) as client:
        response = client.get("/api/storage-settings/browse", headers=ADMIN)
        assert response.status_code == 200, response.text
        assert response.json()["directories"] == expected


def test_directory_browse_honors_instance_filter_and_link_hooks(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """实例级排除名、符号链接校验与链接判定钩子在目录扫描中均被命中。"""
    root = tmp_path / "browse-root"
    root.mkdir()
    (root / "keep_dir").mkdir()
    (root / "excluded_dir").mkdir()
    (root / "linked_dir").mkdir()

    svc = StorageSettingsService()
    rejected_targets: list[Path] = []
    checked_links: list[str] = []

    monkeypatch.setattr(
        svc,
        "_excluded_browse_directory_names",
        lambda: frozenset({"excluded_dir"}),
    )
    monkeypatch.setattr(
        svc,
        "_reject_directory_symlinks",
        lambda target: rejected_targets.append(target),
    )

    def _fake_is_link(child: Path, info: object | None = None) -> bool:
        checked_links.append(child.name)
        return child.name == "linked_dir"

    monkeypatch.setattr(svc, "_is_directory_link", _fake_is_link)

    result = svc.browse_directories(str(root))
    assert rejected_targets == [Path(str(root))]
    assert set(checked_links) == {"keep_dir", "linked_dir"}
    assert [item["name"] for item in result["directories"]] == ["keep_dir"]


def test_directory_browse_propagates_instance_reject_hook_error(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """实例级 _reject_directory_symlinks 抛出的校验异常不被吞掉。"""
    root = tmp_path / "blocked-root"
    root.mkdir()

    svc = StorageSettingsService()

    def _raise_symlink_error(_target: Path) -> None:
        raise CleanroomException(400, "INVALID_PATH", "rejected by instance hook")

    monkeypatch.setattr(svc, "_reject_directory_symlinks", _raise_symlink_error)

    with pytest.raises(CleanroomException) as exc_info:
        svc.browse_directories(str(root))
    assert exc_info.value.status_code == 400
    assert exc_info.value.code == "INVALID_PATH"
