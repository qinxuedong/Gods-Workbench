"""QIN-733 爱发电赞助入口与支持者名单同步脚本契约测试。"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest

from tools import sync_sponsors

_REPO_ROOT = Path(__file__).resolve().parents[3]


def test_build_signature_matches_afdian_spec() -> None:
    params_json = '{"page":1,"per_page":50}'
    sign = sync_sponsors.build_signature("uid_123", "tok_secret", params_json, 1700000000)
    expected = hashlib.md5(
        b'tok_secretparams{"page":1,"per_page":50}ts1700000000user_iduid_123',
        usedforsecurity=False,
    ).hexdigest()  # noqa: S324
    assert sign == expected


def test_sanitize_display_name_strips_markdown_and_newlines() -> None:
    assert sync_sponsors.sanitize_display_name("Alice\n[admin]|`test`") == "Alice admintest"
    assert sync_sponsors.sanitize_display_name("   \r\n ") == "匿名支持者"
    long_name = "A" * 60
    sanitized = sync_sponsors.sanitize_display_name(long_name)
    assert sanitized.endswith("...")
    assert len(sanitized) == sync_sponsors.MAX_NAME_LENGTH + 3


def test_fetch_all_sponsors_paginates_dedups_and_sorts(monkeypatch: pytest.MonkeyPatch) -> None:
    pages = {
        1: {
            "total_page": 2,
            "list": [
                {
                    "user": {"user_id": "u1", "name": "Alice"},
                    "all_sum_amount": "10.00",
                    "last_pay_time": 100,
                },
                {
                    "user": {"user_id": "u2", "name": "Bob"},
                    "all_sum_amount": "120.00",
                    "last_pay_time": 200,
                },
            ],
        },
        2: {
            "total_page": 2,
            "list": [
                {
                    "user": {"user_id": "u1", "name": "Alice_Updated"},
                    "all_sum_amount": "45.00",
                    "last_pay_time": 300,
                },
                {
                    "user": {"user_id": "u3", "name": "Carol"},
                    "all_sum_amount": "5.00",
                    "last_pay_time": 150,
                },
            ],
        },
    }

    def fake_fetch_page(
        user_id: str,
        token: str,
        page: int = 1,
        per_page: int = 50,
        **kwargs: object,
    ) -> dict:
        assert user_id == "uid"
        assert token == "tok"  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
        return pages[page]

    monkeypatch.setattr(sync_sponsors, "fetch_sponsors_page", fake_fetch_page)
    result = sync_sponsors.fetch_all_sponsors("uid", "tok")
    assert [s.user_id for s in result] == ["u2", "u1", "u3"]
    assert result[1].display_name == "Alice_Updated"


def test_render_sponsors_markdown_omits_amounts_and_handles_empty() -> None:
    empty_zh = sync_sponsors.render_sponsors_markdown([], lang="zh")
    empty_en = sync_sponsors.render_sponsors_markdown([], lang="en")
    assert "暂无记录" in empty_zh
    assert "No sponsors yet" in empty_en

    entries = [
        sync_sponsors.SponsorEntry("u1", "TeamA", 200.0, 100),
        sync_sponsors.SponsorEntry("u2", "CoreB", 50.0, 100),
        sync_sponsors.SponsorEntry("u3", "UserC", 10.0, 100),
    ]
    rendered_zh = sync_sponsors.render_sponsors_markdown(entries, lang="zh")
    assert "团队与深度支持者" in rendered_zh
    assert "核心支持者" in rendered_zh
    assert "感谢支持" in rendered_zh
    assert "**TeamA**" in rendered_zh
    assert "200" not in rendered_zh
    assert "50" not in rendered_zh

    rendered_en = sync_sponsors.render_sponsors_markdown(entries, lang="en")
    assert "Major & Team Sponsors" in rendered_en
    assert "Core Sponsors" in rendered_en
    assert "Supporters" in rendered_en


def test_update_readme_section_is_idempotent(tmp_path: Path) -> None:
    readme = tmp_path / "README.md"
    readme.write_text(
        "# Title\n<!-- SPONSORS:START -->\nold\n<!-- SPONSORS:END -->\nFooter\n",
        encoding="utf-8",
    )
    assert sync_sponsors.update_readme_section(readme, "**Alice**") is True
    assert sync_sponsors.update_readme_section(readme, "**Alice**") is False
    text = readme.read_text(encoding="utf-8")
    assert "<!-- SPONSORS:START -->\n**Alice**\n<!-- SPONSORS:END -->" in text

    bad_readme = tmp_path / "BAD.md"
    bad_readme.write_text("# No markers\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Sponsors markers not found"):
        sync_sponsors.update_readme_section(bad_readme, "x")


def test_main_skips_gracefully_without_env(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.delenv("AFDIAN_USER_ID", raising=False)
    monkeypatch.delenv("AFDIAN_TOKEN", raising=False)
    rc = sync_sponsors.main(["--repo-root", str(tmp_path)])
    assert rc == 0


def test_repo_funding_and_readme_markers_present() -> None:
    funding = (_REPO_ROOT / ".github" / "FUNDING.yml").read_text(encoding="utf-8")
    assert "https://ifdian.net/a/godsworkbench" in funding

    for name in ("README.md", "README_EN.md"):
        content = (_REPO_ROOT / name).read_text(encoding="utf-8")
        assert sync_sponsors.START_MARKER in content
        assert sync_sponsors.END_MARKER in content
        assert "https://ifdian.net/a/godsworkbench" in content
