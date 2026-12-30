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
import shlex
import shutil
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


def _find_bash() -> str:
    """定位跨平台可用 bash（Windows 优先 Git Bash，避免误调 WSL 桩）。"""
    if os.name == "nt":
        candidates: list[Path] = []
        git_bin = shutil.which("git")
        if git_bin:
            git_root = Path(git_bin).resolve().parents[1]
            candidates.extend([git_root / "bin" / "bash.exe", git_root / "usr" / "bin" / "bash.exe"])
        candidates.extend(
            [
                Path(r"C:\Program Files\Git\bin\bash.exe"),
                Path(r"C:\Program Files\Git\usr\bin\bash.exe"),
            ]
        )
        for cand in candidates:
            if cand.is_file():
                return str(cand)
    bash = shutil.which("bash")
    assert bash is not None, "当前测试环境缺少 bash 可执行文件"
    return bash


def _get_smoke_step_run() -> str:
    wf = _load_workflow()
    steps = wf["jobs"]["release-docker"]["steps"]
    smoke_step = next(step for step in steps if step.get("id") == "smoke")
    return str(smoke_step["run"])


def _extract_smoke_container_check(smoke_run: str) -> tuple[list[str], str]:
    """提取冒烟第 2 步 `docker run ... python - <<'PY'` 命令行参数与内嵌 Python 脚本。"""
    match = re.search(
        r"(?m)^[ \t]*(docker[ \t]+run[ \t]+[^\n]+?)[ \t]+<<'PY'\n(.*?)\n[ \t]*PY(?:\n|$)",
        smoke_run,
        re.DOTALL,
    )
    assert match is not None, "冒烟步骤缺少真实的 `docker run ... <<'PY'` 容器内校验调用"
    cmd_tokens = shlex.split(match.group(1))
    return cmd_tokens, textwrap.dedent(match.group(2))


def _extract_smoke_run_cycle_fn(smoke_run: str) -> str:
    """提取冒烟第 3 步的 bash `run_cycle()` 函数定义用于行为级子进程验证。"""
    match = re.search(r"(?m)^[ \t]*(run_cycle\(\)\s*\{.*?\n[ \t]*\})(?:\n|$)", smoke_run, re.DOTALL)
    assert match is not None, "冒烟步骤缺少 `run_cycle()` 函数定义"
    return textwrap.dedent(match.group(1))


def _run_smoke_python_check(
    tmp_path: Path,
    *,
    mode: str,
) -> subprocess.CompletedProcess[str]:
    """以真实 `python -` 子进程运行冒烟第 2 步提取出的内嵌校验脚本。"""
    _, script = _extract_smoke_container_check(_get_smoke_step_run())

    override_dir = tmp_path / f"site_{mode}"
    override_dir.mkdir(parents=True, exist_ok=True)

    fake_dist_dir = tmp_path / f"dists_{mode}"
    fake_dist_dir.mkdir(parents=True, exist_ok=True)
    if mode == "dev_pkg_leak":
        for pkg, ver in (("fastapi", "0.115.0"), ("pytest", "9.0.0"), ("ruff", "0.17.6")):
            dist = fake_dist_dir / f"{pkg}-{ver}.dist-info"
            dist.mkdir(parents=True, exist_ok=True)
            (dist / "METADATA").write_text(
                f"Metadata-Version: 2.1\nName: {pkg}\nVersion: {ver}\n",
                encoding="utf-8",
            )
    else:
        for pkg, ver in (("fastapi", "0.115.0"), ("uvicorn", "0.34.0"), ("pydantic", "2.10.0")):
            dist = fake_dist_dir / f"{pkg}-{ver}.dist-info"
            dist.mkdir(parents=True, exist_ok=True)
            (dist / "METADATA").write_text(
                f"Metadata-Version: 2.1\nName: {pkg}\nVersion: {ver}\n",
                encoding="utf-8",
            )

    if mode == "clean_ok":
        ffmpeg_patch = textwrap.dedent(
            """\
            import gw.core.ffmpeg_resolver as _fr

            _fr.resolve_ffmpeg_tool = lambda name: _fr.FfmpegResolution(
                path=f"/usr/bin/{name}", source="path"
            )
            _fr.probe_tool_version = lambda path, timeout_seconds=5.0: (
                f"{path.rsplit('/', 1)[-1]} version 7.1.6-test"
            )
            """
        )
    else:
        ffmpeg_patch = ""

    sitecustomize = textwrap.dedent(
        f"""\
        import importlib.metadata as _meta
        from pathlib import Path as _Path

        _FAKE_DIST_ROOT = _Path({str(fake_dist_dir)!r})

        def _fake_distributions(*args, **kwargs):
            return [
                _meta.PathDistribution(p)
                for p in sorted(_FAKE_DIST_ROOT.glob("*.dist-info"))
            ]

        _meta.distributions = _fake_distributions
        """
    ) + ffmpeg_patch
    (override_dir / "sitecustomize.py").write_text(sitecustomize, encoding="utf-8")

    env = os.environ.copy()
    existing_pp = env.get("PYTHONPATH", "")
    pp_parts = [str(override_dir), str(_REPO_ROOT)]
    if existing_pp:
        pp_parts.append(existing_pp)
    env["PYTHONPATH"] = os.pathsep.join(pp_parts)
    if mode == "ffmpeg_missing":
        env["GW_FFMPEG"] = str(tmp_path / "nonexistent_ffmpeg_dir")
    else:
        env.pop("GW_FFMPEG", None)

    return subprocess.run(
        [sys.executable, "-"],
        input=script,
        cwd=_REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
        check=False,
    )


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
    proc = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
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

    # 冒烟步骤须启用 fail-closed 选项并挂载引导目录 tmpfs；详细容器接线与退出码由下方行为测试验证。
    smoke_run = steps[idx_smoke]["run"]
    assert "set -euo pipefail" in smoke_run
    assert "Gods Workbench:" in smoke_run


def test_release_workflow_smoke_container_check_invocation_and_behavior(tmp_path: Path) -> None:
    """R1 必改 1：精确校验 `docker run -i ... python -` 接线，并真实子进程执行内嵌校验脚本。"""
    smoke_run = _get_smoke_step_run()
    cmd_tokens, _ = _extract_smoke_container_check(smoke_run)

    assert cmd_tokens[:2] == ["docker", "run"], f"冒烟第 2 步必须直接调用 docker run：{cmd_tokens}"
    assert "${LOCAL_IMAGE}" in cmd_tokens, f"冒烟第 2 步缺少镜像变量参数：{cmd_tokens}"
    img_idx = cmd_tokens.index("${LOCAL_IMAGE}")
    flags = cmd_tokens[2:img_idx]
    container_cmd = cmd_tokens[img_idx + 1 :]

    assert "--rm" in flags
    assert "-i" in flags or "--interactive" in flags, (
        f"docker run 缺少 -i/--interactive，heredoc stdin 不会进入容器导致校验恒绿：{cmd_tokens}"
    )
    assert "--read-only" in flags
    assert "--user" in flags and flags[flags.index("--user") + 1] == "10001:10001"
    assert "--tmpfs" in flags and flags[flags.index("--tmpfs") + 1] == "/tmp"  # noqa: S108  # 断言 Docker 只读容器 tmpfs 挂载参数
    assert container_cmd == ["python", "-"], (
        f"容器内必须以 `python -` 从 stdin 读取 heredoc 脚本：{container_cmd}"
    )

    # 1. 正常干净运行环境 + ffmpeg/ffprobe 可解析 → 返回 0 且打印两行版本就绪日志。
    proc_ok = _run_smoke_python_check(tmp_path, mode="clean_ok")
    assert proc_ok.returncode == 0, f"正常环境冒烟校验意外失败：{proc_ok.stderr}"
    assert "ffmpeg ok: /usr/bin/ffmpeg" in proc_ok.stdout
    assert "ffprobe ok: /usr/bin/ffprobe" in proc_ok.stdout

    # 2. 模拟生产镜像混入 pytest/ruff 测试包 → 必须 fail-closed 非零退出。
    proc_leak = _run_smoke_python_check(tmp_path, mode="dev_pkg_leak")
    assert proc_leak.returncode != 0, "混入测试包时冒烟校验未拦截"
    assert "pytest" in proc_leak.stderr and "ruff" in proc_leak.stderr

    # 3. 模拟 resolve_ffmpeg_tool 解析失败（GW_FFMPEG 指向不存在目录）→ 必须 fail-closed 非零退出。
    proc_no_ffmpeg = _run_smoke_python_check(tmp_path, mode="ffmpeg_missing")
    assert proc_no_ffmpeg.returncode != 0, "ffmpeg 解析失败时冒烟校验未拦截"
    assert "ffmpeg" in proc_no_ffmpeg.stderr and "not_found" in proc_no_ffmpeg.stderr


@pytest.mark.parametrize(
    ("fake_exit_code", "simulate_timeout", "expect_ok"),
    [
        ("0", False, True),
        ("1", False, False),
        ("124", False, False),
        ("137", False, False),
        ("143", False, False),
        ("0", True, False),
    ],
)
def test_release_workflow_smoke_sigterm_exit_code_gate(
    tmp_path: Path,
    fake_exit_code: str,
    simulate_timeout: bool,
    expect_ok: bool,
) -> None:
    """R1 必改 2：真实 bash 执行冒烟 `run_cycle()`，仅退出码 0 通过，1/124/137/143 与超时均失败。"""
    run_cycle_fn = _extract_smoke_run_cycle_fn(_get_smoke_step_run())
    kill_log = tmp_path / "kill_args.txt"
    smoke_root = tmp_path / "smoke_root"
    smoke_root.mkdir(parents=True, exist_ok=True)

    harness = textwrap.dedent(
        """\
        set -euo pipefail
        LOCAL_IMAGE="gods-workbench:smoke-test"
        SMOKE_HOST="127.0.0.1"
        SMOKE_PORT="20771"
        cid=""
        docker() {
          local sub="$1"
          shift
          case "${sub}" in
            run)
              echo "fake-cid-001"
              ;;
            kill)
              printf '%s\\n' "$*" >> "${KILL_LOG}"
              ;;
            wait)
              echo "${FAKE_EXIT_CODE}"
              ;;
            logs)
              echo "INFO: fake container logs"
              ;;
            rm)
              return 0
              ;;
            *)
              echo "unexpected docker subcommand: ${sub}" >&2
              return 99
              ;;
          esac
        }
        timeout() {
          if [[ "${SIMULATE_TIMEOUT}" == "1" ]]; then
            return 124
          fi
          shift
          "$@"
        }
        curl() {
          echo '{"status":"ok"}'
        }
        sleep() {
          return 0
        }
        """
    ) + "\n" + run_cycle_fn + '\nrun_cycle "cold-start"\n'

    env = os.environ.copy()
    env.update(
        {
            "FAKE_EXIT_CODE": fake_exit_code,
            "SIMULATE_TIMEOUT": "1" if simulate_timeout else "0",
            "KILL_LOG": kill_log.as_posix(),
            "smoke_root": smoke_root.as_posix(),
        }
    )
    proc = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [_find_bash(), "-s"],
        input=harness,
        cwd=_REPO_ROOT,
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=20,
        check=False,
    )
    if expect_ok:
        assert proc.returncode == 0, f"退出码 0 预期通过却失败：{proc.stderr}"
        assert "--signal=SIGTERM" in kill_log.read_text(encoding="utf-8")
    else:
        assert proc.returncode != 0, (
            f"非法退出码/超时应被拦截（exit_code={fake_exit_code}, timeout={simulate_timeout}）："
            f"stdout={proc.stdout!r}, stderr={proc.stderr!r}"
        )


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
    proc = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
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
