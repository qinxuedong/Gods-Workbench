"""从爱发电 OpenAPI 自动同步支持者致谢名单至中英文 README。"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from pathlib import Path

AFDIAN_QUERY_SPONSOR_URL = "https://afdian.com/api/open/query-sponsor"
START_MARKER = "<!-- SPONSORS:START -->"
END_MARKER = "<!-- SPONSORS:END -->"
DEFAULT_PER_PAGE = 50
MAX_NAME_LENGTH = 48


@dataclass(frozen=True)
class SponsorEntry:
    """单个支持者的脱敏展示信息（仅用于排序与分组，不公开金额）。"""

    user_id: str
    display_name: str
    total_amount: float
    last_pay_time: int


def build_signature(user_id: str, token: str, params_json: str, ts: int) -> str:
    """按爱发电 OpenAPI 规范生成 MD5 签名。"""
    raw = f"{token}params{params_json}ts{ts}user_id{user_id}"
    return hashlib.md5(raw.encode("utf-8"), usedforsecurity=False).hexdigest()  # noqa: S324


def sanitize_display_name(raw_name: str) -> str:
    """清理支持者昵称，避免换行或 Markdown 特殊字符破坏文档结构。"""
    cleaned = re.sub(r"[\r\n\t]+", " ", (raw_name or "").strip())
    cleaned = re.sub(r"[\\`*~[\]<>|]", "", cleaned)
    cleaned = re.sub(r"\s{2,}", " ", cleaned).strip()
    if not cleaned:
        return "匿名支持者"
    if len(cleaned) > MAX_NAME_LENGTH:
        return f"{cleaned[:MAX_NAME_LENGTH]}..."
    return cleaned


def parse_sponsor_item(item: dict) -> SponsorEntry | None:
    """将爱发电返回的单个赞助条目解析为脱敏结构。"""
    user = item.get("user")
    if not isinstance(user, dict):
        return None
    user_id = str(user.get("user_id") or "").strip()
    if not user_id:
        return None
    display_name = sanitize_display_name(str(user.get("name") or ""))
    try:
        total_amount = float(item.get("all_sum_amount") or 0.0)
    except (TypeError, ValueError):
        total_amount = 0.0
    try:
        last_pay_time = int(item.get("last_pay_time") or 0)
    except (TypeError, ValueError):
        last_pay_time = 0
    return SponsorEntry(
        user_id=user_id,
        display_name=display_name,
        total_amount=total_amount,
        last_pay_time=last_pay_time,
    )


def fetch_sponsors_page(
    user_id: str,
    token: str,
    page: int = 1,
    per_page: int = DEFAULT_PER_PAGE,
    *,
    ts: int | None = None,
    endpoint: str = AFDIAN_QUERY_SPONSOR_URL,
    timeout: float = 15.0,
) -> dict:
    """请求爱发电 query-sponsor 单页数据。"""
    timestamp = int(time.time()) if ts is None else ts
    params_json = json.dumps(
        {"page": page, "per_page": per_page},
        separators=(",", ":"),
        ensure_ascii=False,
    )
    payload = {
        "user_id": user_id,
        "params": params_json,
        "ts": timestamp,
        "sign": build_signature(user_id, token, params_json, timestamp),
    }
    req = urllib.request.Request(  # noqa: S310  # 仅请求固定 HTTPS 赞助商 API 端点
        endpoint,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:  # noqa: S310  # 仅请求固定 HTTPS 赞助商 API 端点
        data = json.loads(resp.read().decode("utf-8"))
    if not isinstance(data, dict) or data.get("ec") != 200:
        msg = data.get("em") if isinstance(data, dict) else "invalid response"
        raise RuntimeError(f"Afdian API returned error: {msg}")
    return data.get("data") or {}


def fetch_all_sponsors(
    user_id: str,
    token: str,
    *,
    per_page: int = DEFAULT_PER_PAGE,
    endpoint: str = AFDIAN_QUERY_SPONSOR_URL,
) -> list[SponsorEntry]:
    """分页拉取全部支持者并按累计支持度与时间排序去重。"""
    by_user_id: dict[str, SponsorEntry] = {}
    page = 1
    total_page = 1
    while page <= total_page:
        page_data = fetch_sponsors_page(
            user_id,
            token,
            page=page,
            per_page=per_page,
            endpoint=endpoint,
        )
        total_page = max(1, int(page_data.get("total_page") or 1))
        for raw_item in page_data.get("list") or []:
            if not isinstance(raw_item, dict):
                continue
            entry = parse_sponsor_item(raw_item)
            if entry is not None:
                by_user_id[entry.user_id] = entry
        page += 1
    return sorted(
        by_user_id.values(),
        key=lambda item: (-item.total_amount, -item.last_pay_time, item.display_name),
    )


def render_sponsors_markdown(sponsors: list[SponsorEntry], *, lang: str = "zh") -> str:
    """将支持者列表渲染为不含金额敏感信息的 Markdown 块。"""
    if not sponsors:
        if lang == "en":
            return "_No sponsors yet — be the first to support the project!_"
        return "_暂无记录，欢迎通过上方入口成为第一位支持者！_"

    tiers: list[tuple[str, list[SponsorEntry]]] = []
    major = [s for s in sponsors if s.total_amount >= 100.0]
    core = [s for s in sponsors if 30.0 <= s.total_amount < 100.0]
    supporters = [s for s in sponsors if s.total_amount < 30.0]

    if lang == "en":
        if major:
            tiers.append(("#### Major & Team Sponsors", major))
        if core:
            tiers.append(("#### Core Sponsors", core))
        if supporters:
            tiers.append(("#### Supporters", supporters))
    else:
        if major:
            tiers.append(("#### 团队与深度支持者", major))
        if core:
            tiers.append(("#### 核心支持者", core))
        if supporters:
            tiers.append(("#### 感谢支持", supporters))

    lines: list[str] = []
    for heading, entries in tiers:
        lines.append(heading)
        lines.append("")
        names = " · ".join(f"**{entry.display_name}**" for entry in entries)
        lines.append(names)
        lines.append("")
    return "\n".join(lines).rstrip()


def update_readme_section(readme_path: Path, rendered_block: str) -> bool:
    """幂等替换 README 中 SPONSORS 占位区内容，返回是否发生变更。"""
    content = readme_path.read_text(encoding="utf-8")
    start_idx = content.find(START_MARKER)
    end_idx = content.find(END_MARKER)
    if start_idx == -1 or end_idx == -1 or end_idx < start_idx:
        raise ValueError(f"Sponsors markers not found in {readme_path}")

    prefix = content[: start_idx + len(START_MARKER)]
    suffix = content[end_idx:]
    new_content = f"{prefix}\n{rendered_block}\n{suffix}"
    if new_content == content:
        return False
    readme_path.write_text(new_content, encoding="utf-8", newline="\n")
    return True


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Sync Afdian sponsors to README files.")
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=Path(__file__).resolve().parents[1],
        help="Repository root directory.",
    )
    args = parser.parse_args(argv)

    user_id = os.environ.get("AFDIAN_USER_ID", "").strip()
    token = os.environ.get("AFDIAN_TOKEN", "").strip()
    if not user_id or not token:
        print("AFDIAN_USER_ID or AFDIAN_TOKEN is not set; skipping sponsors sync.")
        return 0

    try:
        sponsors = fetch_all_sponsors(user_id, token)
    except (urllib.error.URLError, RuntimeError, ValueError) as exc:
        print(f"Failed to fetch Afdian sponsors: {exc}", file=sys.stderr)
        return 1

    targets = [
        (args.repo_root / "README.md", "zh"),
        (args.repo_root / "README_EN.md", "en"),
    ]
    changed_count = 0
    for path, lang in targets:
        if not path.exists():
            continue
        block = render_sponsors_markdown(sponsors, lang=lang)
        if update_readme_section(path, block):
            changed_count += 1
            print(f"Updated {path.name} ({len(sponsors)} sponsors).")
        else:
            print(f"No changes for {path.name}.")

    print(f"Done. {changed_count} file(s) updated.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
