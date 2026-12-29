# Copyright 2026 qinxuedong (Gods-Workbench Authors)
# SPDX-License-Identifier: FSL-1.1-Apache-2.0
#
# Licensed under the Functional Source License, Version 1.1, Apache 2.0
# Future License (the "License"); you may not use this file except in
# compliance with the License. You may obtain a copy of the License at
#     https://fsl.software/
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""QIN-798 生产 Docker 镜像与 GHCR 自动发布工作流契约测试。"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import textwrap
from pathlib import Path
from typing import Any

import pytest
import yaml

_REPO_ROOT = Path(__file__).resolve().parents[3]
_DOCKERFILE = _REPO_ROOT / "deploy" / "docker" / "Dockerfile"
_WORKFLOW = _REPO_ROOT / ".github" / "workflows" / "release-docker.yml"
_RUNTIME_LOCK = _REPO_ROOT / "requirements.runtime.lock.hashes"
_GW_INIT = _REPO_ROOT / "gw" / "__init__.py"

_BANNED_DEV_PACKAGES = frozenset(
    {
        "execnet",
        "greenlet",
        "iniconfig",
        "playwright",
        "pluggy",
        "pyee",
        "pygments",
        "pytest",
        "pytest-xdist",
        "ruff",
    }
)


def _load_workflow() -> dict[str, Any]:
    data = yaml.safe_load(_WORKFLOW.read_text(encoding="utf-8"))
    assert isinstance(data, dict)
    return data


def _workflow_triggers(data: dict[str, Any]) -> dict[str, Any]:
    # PyYAML 1.1 可能把裸 `on` 解析为布尔 True。
    triggers = data.get("on") if "on" in data else data.get(True)
    assert isinstance(triggers, dict), "工作流缺少 on 触发配置"
    return triggers


def _extract_embedded_python(step_run: str) -> str:
    match = re.search(r"python3\s+-\s+<<'PY'\n(.*?)\n\s*PY(?:\n|$)", step_run, re.DOTALL)
    assert match is not None, "未能在工作流步骤中定位内嵌 python3 heredoc 脚本"
    return textwrap.dedent(match.group(1))


def _core_version() -> str:
    text = _GW_INIT.read_text(encoding="utf-8")
    match = re.search(r'__version__\s*=\s*"([^"]+)"', text)
    assert match is not None
    return match.group(1)


def _parse_github_output(path: Path) -> dict[str, str]:
    outputs: dict[str, str] = {}
    lines = path.read_text(encoding="utf-8").splitlines()
    idx = 0
    while idx < len(lines):
        line = lines[idx]
        if "<<" in line:
            key, marker = line.split("<<", 1)
            buf: list[str] = []
            idx += 1
            while idx < len(lines) and lines[idx] != marker:
                buf.append(lines[idx])
                idx += 1
            outputs[key] = "\n".join(buf)
        elif "=" in line:
            key, value = line.split("=", 1)
            outputs[key] = value
        idx += 1
    return outputs


def _run_meta_step_script(
    tmp_path: Path,
    *,
    event_name: str,
    release_tag: str = "",
    release_prerelease: str = "false",
    input_version: str = "",
    input_dry_run: str = "true",
    input_push_latest: str = "true",
) -> tuple[subprocess.CompletedProcess[str], dict[str, str]]:
    wf = _load_workflow()
    steps = wf["jobs"]["release-docker"]["steps"]
    meta_step = next(step for step in steps if step.get("id") == "meta")
    script = _extract_embedded_python(meta_step["run"])

    out_file = tmp_path / "github_output.txt"
    out_file.write_text("", encoding="utf-8")

    env = os.environ.copy()
    env.update(
        {
            "EVENT_NAME": event_name,
            "RELEASE_TAG": release_tag,
            "RELEASE_PRERELEASE": release_prerelease,
            "INPUT_VERSION": input_version,
            "INPUT_DRY_RUN": input_dry_run,
            "INPUT_PUSH_LATEST": input_push_latest,
            "IMAGE_NAME": "ghcr.io/qinxuedong/gods-workbench",
            "GITHUB_OUTPUT": str(out_file),
        }
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=_REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=15,
        check=False,
    )
    parsed = _parse_github_output(out_file) if out_file.is_file() else {}
    return proc, parsed


def test_dockerfile_installs_ffmpeg_uses_runtime_lock_and_keeps_license_header() -> None:
    """AC1 & AC2：Dockerfile 保持首行 syntax、FSL 许可头、ffmpeg 无缓存安装、运行期锁与健康检查。"""
    source = _DOCKERFILE.read_text(encoding="utf-8")
    lines = source.splitlines()

    assert lines[0] == "# syntax=docker/dockerfile:1", "Dockerfile 第 1 行必须为 syntax 指令"
    assert "SPDX-License-Identifier: FSL-1.1-Apache-2.0" in "\n".join(lines[:15])
    assert ("Licensed under the " + "Apache License, Version 2.0") not in source

    assert re.search(r"^FROM python:3\.11-slim(?:\s|$)", source, re.MULTILINE)
    assert re.search(
        r"apt-get\s+update\s*\\?\s*&&.*apt-get\s+install\s+-y\s+--no-install-recommends\s+ffmpeg"
        r".*rm\s+-rf\s+/var/lib/apt/lists/\*",
        source,
        re.DOTALL,
    ), "ffmpeg 必须以 --no-install-recommends 安装并在同层清理 apt 索引缓存"

    assert "COPY requirements.runtime.lock.hashes /tmp/requirements.runtime.lock.hashes" in source
    assert (
        "pip install --no-cache-dir --require-hashes -r /tmp/requirements.runtime.lock.hashes"
        in source
    )
    assert "rm -f /tmp/requirements.runtime.lock.hashes" in source
    assert "requirements.lock.hashes" not in source
    assert "requirements-dev.txt" not in source

    assert "GW_AUTH_MODE=oidc" in source
    assert "chmod -R a+rX /app" in source
    assert "EXPOSE 2077" in source
    assert re.search(r"^HEALTHCHECK\b.*2077.*/healthz", source, re.MULTILINE | re.DOTALL)
    assert re.search(r'^CMD\s+\[\s*"python"\s*,\s*"run\.py"\s*,\s*"--prod"\s*\]', source, re.MULTILINE)


def test_runtime_lock_consumed_by_dockerfile_excludes_all_dev_test_packages() -> None:
    """AC2：Dockerfile 消费的运行期哈希锁不含任何禁止测试/开发包，且每条均有 sha256 哈希。"""
    lock_text = _RUNTIME_LOCK.read_text(encoding="utf-8")
    packages: set[str] = set()
    for raw in lock_text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        assert "--hash=sha256:" in line, f"运行期锁缺少 sha256 哈希：{line}"
        pkg = re.split(r"[=<>!~\s;]", line, maxsplit=1)[0]
        packages.add(re.sub(r"[-_.]+", "-", pkg).lower())

    assert packages, "requirements.runtime.lock.hashes 不得为空"
    leaked = sorted(packages & _BANNED_DEV_PACKAGES)
    assert not leaked, f"生产镜像消费的运行期锁误含测试/开发依赖：{leaked}"


def test_release_workflow_triggers_permissions_concurrency_and_order() -> None:
    """AC3 & 风险项：仅正式 Release/手动触发、最小权限、并发保护、先本地冒烟再推 GHCR。"""
    raw_text = _WORKFLOW.read_text(encoding="utf-8")
    assert "SPDX-License-Identifier: FSL-1.1-Apache-2.0" in raw_text

    wf = _load_workflow()
    triggers = _workflow_triggers(wf)

    # 严禁在普通 PR 或日常 push 触发镜像推送。
    assert set(triggers.keys()) == {"release", "workflow_dispatch"}
    assert triggers["release"]["types"] == ["published"]
    assert triggers["workflow_dispatch"]["inputs"]["dry_run"]["default"] is True

    # 最小权限：仅 contents: read 与 packages: write；不引入外部长期密钥。
    assert wf["permissions"] == {"contents": "read", "packages": "write"}
    referenced_secrets = set(re.findall(r"secrets\.([A-Za-z0-9_]+)", raw_text))
    assert referenced_secrets == {"GITHUB_TOKEN"}, f"发现非 GITHUB_TOKEN 密钥引用：{referenced_secrets}"

    # 异步/乱序风险项：同一 ref 走并发串行保护。
    concurrency = wf["concurrency"]
    assert "github.ref" in str(concurrency["group"])
    assert concurrency["cancel-in-progress"] is False

    job = wf["jobs"]["release-docker"]
    assert job["env"]["IMAGE_NAME"] == "ghcr.io/qinxuedong/gods-workbench"
    assert job["env"]["PLATFORMS"] == "linux/amd64"

    steps = job["steps"]
    idx_meta = next(i for i, s in enumerate(steps) if s.get("id") == "meta")
    idx_local_build = next(
        i
        for i, s in enumerate(steps)
        if str(s.get("uses", "")).startswith("docker/build-push-action@")
        and s.get("with", {}).get("load") is True
        and s.get("with", {}).get("push") is False
    )
    idx_smoke = next(i for i, s in enumerate(steps) if s.get("id") == "smoke")
    idx_login = next(
        i for i, s in enumerate(steps) if str(s.get("uses", "")).startswith("docker/login-action@")
    )
    idx_push = next(i for i, s in enumerate(steps) if s.get("id") == "push")
    idx_artifact = next(
        i
        for i, s in enumerate(steps)
        if str(s.get("uses", "")).startswith("actions/upload-artifact@")
    )

    # 严格状态迁移顺序：版本校验 -> 本地构建 -> 容器冒烟 -> 登录 GHCR -> 推送 -> 上传摘要。
    assert idx_meta < idx_local_build < idx_smoke < idx_login < idx_push < idx_artifact

    # 登录与推送必须在 should_push == 'true' 条件下执行。
    assert "steps.meta.outputs.should_push == 'true'" in str(steps[idx_login].get("if", ""))
    assert "steps.meta.outputs.should_push == 'true'" in str(steps[idx_push].get("if", ""))
    assert steps[idx_login]["with"]["registry"] == "ghcr.io"
    assert steps[idx_push]["with"]["push"] is True
    assert steps[idx_push]["with"]["file"] == "deploy/docker/Dockerfile"

    # 冒烟步骤须覆盖依赖瘦身、ffmpeg_resolver、只读非 root 冷启动与 SIGTERM 退出。
    smoke_run = steps[idx_smoke]["run"]
    assert "set -euo pipefail" in smoke_run
    assert "resolve_ffmpeg_tool" in smoke_run
    assert "--read-only" in smoke_run
    assert "Gods Workbench:" in smoke_run
    assert "--user 10001:10001" in smoke_run
    assert "--signal=SIGTERM" in smoke_run


def test_release_workflow_meta_script_stable_and_prerelease_policy(tmp_path: Path) -> None:
    """真实执行工作流版本策略脚本：稳定版推 version+latest，预发布仅推 version。"""
    ver = _core_version()

    proc_stable, out_stable = _run_meta_step_script(
        tmp_path,
        event_name="release",
        release_tag=f"v{ver}",
        release_prerelease="false",
    )
    assert proc_stable.returncode == 0, proc_stable.stderr
    assert out_stable["version"] == ver
    assert out_stable["should_push"] == "true"
    assert out_stable["tag_latest"] == "true"
    assert out_stable["tags"].splitlines() == [
        f"ghcr.io/qinxuedong/gods-workbench:{ver}",
        "ghcr.io/qinxuedong/gods-workbench:latest",
    ]

    proc_pre, out_pre = _run_meta_step_script(
        tmp_path,
        event_name="release",
        release_tag=f"v{ver}-rc.1",
        release_prerelease="true",
    )
    assert proc_pre.returncode == 0, proc_pre.stderr
    assert out_pre["version"] == f"{ver}-rc.1"
    assert out_pre["should_push"] == "true"
    assert out_pre["tag_latest"] == "false"
    assert out_pre["tags"].splitlines() == [
        f"ghcr.io/qinxuedong/gods-workbench:{ver}-rc.1",
    ]


@pytest.mark.parametrize(
    ("event_name", "release_tag", "input_version"),
    [
        ("release", "v99.99.99", ""),
        ("release", "invalid-tag", ""),
        ("workflow_dispatch", "", "99.99.99"),
        ("pull_request", "v0.2.0", ""),
        ("push", "v0.2.0", ""),
    ],
)
def test_release_workflow_meta_script_fails_closed_on_mismatch_or_disallowed_event(
    tmp_path: Path,
    event_name: str,
    release_tag: str,
    input_version: str,
) -> None:
    """异步/失败风险项：版本不一致、非法标签或非发布事件必须 fail-closed 非零退出。"""
    proc, out = _run_meta_step_script(
        tmp_path,
        event_name=event_name,
        release_tag=release_tag,
        input_version=input_version,
    )
    assert proc.returncode != 0
    assert out == {}


def test_release_workflow_dispatch_dry_run_blocks_push(tmp_path: Path) -> None:
    """手动触发默认 dry_run=true 时仅构建与冒烟，不推送 GHCR。"""
    ver = _core_version()
    proc, out = _run_meta_step_script(
        tmp_path,
        event_name="workflow_dispatch",
        input_version="",
        input_dry_run="true",
        input_push_latest="true",
    )
    assert proc.returncode == 0, proc.stderr
    assert out["version"] == ver
    assert out["should_push"] == "false"
    assert out["tag_latest"] == "false"


def test_release_workflow_summary_script_writes_manifest_and_step_summary(tmp_path: Path) -> None:
    """真实执行摘要脚本：产出可回滚核对的 JSON 清单与 Step Summary。"""
    wf = _load_workflow()
    steps = wf["jobs"]["release-docker"]["steps"]
    summary_step = next(s for s in steps if "摘要与 Digest 清单" in str(s.get("name", "")))
    script = _extract_embedded_python(summary_step["run"])

    summary_file = tmp_path / "step_summary.md"
    env = os.environ.copy()
    env.update(
        {
            "VERSION": "0.2.0",
            "SHOULD_PUSH": "true",
            "TAG_LATEST": "true",
            "TAGS": "ghcr.io/qinxuedong/gods-workbench:0.2.0\nghcr.io/qinxuedong/gods-workbench:latest",
            "PLATFORMS": "linux/amd64",
            "IMAGE_DIGEST": "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            "UNCOMPRESSED_BYTES": "450000000",
            "COMPRESSED_BYTES": "180000000",
            "COMMIT_SHA": "abcdef1234567890abcdef1234567890abcdef12",
            "GITHUB_STEP_SUMMARY": str(summary_file),
        }
    )
    proc = subprocess.run(
        [sys.executable, "-c", script],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=15,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr

    manifest = json.loads((tmp_path / "docker-release-manifest.json").read_text(encoding="utf-8"))
    assert manifest["version"] == "0.2.0"
    assert manifest["pushed"] is True
    assert manifest["digest"].startswith("sha256:")
    assert manifest["smoke_verified"] is True
    assert manifest["tags"] == [
        "ghcr.io/qinxuedong/gods-workbench:0.2.0",
        "ghcr.io/qinxuedong/gods-workbench:latest",
    ]
    summary_text = summary_file.read_text(encoding="utf-8")
    assert "sha256:0123456789abcdef" in summary_text
    assert "ghcr.io/qinxuedong/gods-workbench:0.2.0" in summary_text
