"""QIN-778：Windows 系统工具非 UTF-8 输出不得在子进程读取线程抛 UnicodeDecodeError。

覆盖：
- ``gw/core/trusted_local.py``：``whoami`` / ``icacls`` / ``icacls /save`` 三处调用；
- ``gw/asset_registry/asr_transcription.py``：``_run`` 子进程解码；
- 防回归：AST 扫描 ``gw/`` 下 ``text=True`` / ``universal_newlines=True`` 且未显式
  ``errors=`` 的 subprocess 调用集合为空。
"""

from __future__ import annotations

import ast
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

from gw.asset_registry import asr_transcription
from gw.core import trusted_local

REPO_ROOT = Path(__file__).resolve().parents[3]
_GBK_WARNING = "警告：中文提示".encode("gbk")
_WHOAMI_GBK = '"DESKTOP-QIN778\\张三","S-1-5-21-1234567890-1001"\r\n'.encode("gbk")
_ICACLS_GBK = "已成功处理 1 个文件".encode("gbk")


def _emulate_text_mode(stdout: bytes, stderr: bytes, kwargs: dict) -> tuple[bytes | str, bytes | str]:
    """按真实 ``subprocess`` 语义返回 stdout/stderr。

    ``text=True`` 且未显式指定 ``encoding`` 等价于跟随进程 locale；这里固定按
    ``PYTHONUTF8=1`` 场景（UTF-8 strict）复现 ``_readerthread`` 的
    ``UnicodeDecodeError``。显式传了 ``encoding`` / ``errors`` 时按调用方参数解码。
    """
    text_mode = bool(kwargs.get("text") or kwargs.get("universal_newlines"))
    encoding = kwargs.get("encoding")
    if not text_mode and not encoding:
        return stdout, stderr
    codec = encoding or "utf-8"
    errors = kwargs.get("errors") or "strict"
    return stdout.decode(codec, errors), stderr.decode(codec, errors)


class _FakeWindowsCommands:
    """替换 subprocess.run：whoami / icacls 均返回中文 Windows 的 GBK 字节输出。"""

    def __init__(
        self,
        *,
        whoami_stdout: bytes = _WHOAMI_GBK,
        icacls_stdout: bytes = _ICACLS_GBK,
        acl_payload: bytes | None = None,
    ) -> None:
        self.whoami_stdout = whoami_stdout
        self.icacls_stdout = icacls_stdout
        self.acl_payload = acl_payload
        self.calls: list[tuple[list[str], dict]] = []

    def __call__(self, args, **kwargs):
        arguments = [str(item) for item in args]
        self.calls.append((arguments, dict(kwargs)))
        command = Path(arguments[0]).name.lower()
        if command.startswith("whoami"):
            stdout, returncode = self.whoami_stdout, 0
        else:
            stdout, returncode = self.icacls_stdout, 0
            if self.acl_payload is not None and "/save" in arguments:
                acl_file = Path(arguments[arguments.index("/save") + 1])
                acl_file.write_bytes(self.acl_payload)
        stdout_value, stderr_value = _emulate_text_mode(stdout, b"", kwargs)
        return subprocess.CompletedProcess(arguments, returncode, stdout_value, stderr_value)


@pytest.fixture(autouse=True)
def _clear_windows_sid_cache():
    def clear() -> None:
        cache_clear = getattr(trusted_local._windows_current_sid, "cache_clear", None)
        if cache_clear is not None:
            cache_clear()

    clear()
    yield
    clear()


def test_decode_command_output_falls_back_without_raising():
    assert trusted_local._decode_command_output("中文输出".encode("gbk")) == "中文输出"
    assert trusted_local._decode_command_output("中文输出".encode()) == "中文输出"
    assert trusted_local._decode_command_output(b"") == ""
    assert trusted_local._decode_command_output(None) == ""
    assert isinstance(trusted_local._decode_command_output(b"\xff\xfe\xff"), str)


def test_windows_current_sid_parses_gbk_whoami_output(monkeypatch):
    fake = _FakeWindowsCommands()
    monkeypatch.setattr(trusted_local.subprocess, "run", fake)

    assert trusted_local._windows_current_sid() == "S-1-5-21-1234567890-1001"
    command, kwargs = fake.calls[0]
    assert command[:2] == ["whoami", "/user"]
    # 不得再使用跟随进程 locale 的默认文本解码
    assert not (kwargs.get("text") or kwargs.get("universal_newlines"))


def test_restrict_windows_acl_tolerates_gbk_icacls_output(monkeypatch, tmp_path):
    fake = _FakeWindowsCommands()
    monkeypatch.setattr(trusted_local.subprocess, "run", fake)

    trusted_local._restrict_windows_acl(tmp_path / "trusted_local.key")

    assert [call[0][0] for call in fake.calls] == ["whoami", "icacls"]
    assert all(
        not (kwargs.get("text") or kwargs.get("universal_newlines"))
        for _, kwargs in fake.calls
    )


def test_windows_dacl_sids_parses_utf16le_save_file_under_gbk_stdout(monkeypatch, tmp_path):
    sddl = (
        "D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"
        "(A;OICI;FA;;;S-1-5-21-1234567890-1001)\r\n"
    )
    fake = _FakeWindowsCommands(acl_payload=sddl.encode("utf-16-le"))
    monkeypatch.setattr(trusted_local.subprocess, "run", fake)
    secret = tmp_path / "trusted_local.key"

    trustees, inheritance_broken = trusted_local._windows_dacl_sids(secret)

    assert "S-1-5-21-1234567890-1001" in trustees
    assert "S-1-5-18" in trustees  # SY
    assert "S-1-5-32-544" in trustees  # BA
    assert inheritance_broken is True
    assert fake.calls[0][0][:2] == ["icacls", str(secret)]


def test_asr_run_keeps_utf8_json_stdout_with_gbk_stderr(monkeypatch):
    stdout_bytes = b'{"streams":[{"index":0}]}'

    def fake_run(args, **kwargs):
        stdout, stderr = _emulate_text_mode(stdout_bytes, _GBK_WARNING, kwargs)
        return subprocess.CompletedProcess(args, 0, stdout, stderr)

    monkeypatch.setattr(asr_transcription.subprocess, "run", fake_run)

    result = asr_transcription._run(["ffprobe", "-of", "json"], timeout=5)

    assert json.loads(result.stdout) == {"streams": [{"index": 0}]}
    assert isinstance(result.stderr, str)


def test_asr_run_never_raises_on_non_utf8_stdout(monkeypatch):
    def fake_run(args, **kwargs):
        stdout, stderr = _emulate_text_mode(_GBK_WARNING, _GBK_WARNING, kwargs)
        return subprocess.CompletedProcess(args, 0, stdout, stderr)

    monkeypatch.setattr(asr_transcription.subprocess, "run", fake_run)

    result = asr_transcription._run(["ffprobe"], timeout=5)

    assert isinstance(result.stdout, str)
    assert isinstance(result.stderr, str)


def test_probe_has_audio_survives_gbk_stderr(monkeypatch, tmp_path):
    stdout_bytes = b'{"streams":[{"index":0}]}'

    def fake_run(args, **kwargs):
        stdout, stderr = _emulate_text_mode(stdout_bytes, _GBK_WARNING, kwargs)
        return subprocess.CompletedProcess(args, 0, stdout, stderr)

    monkeypatch.setattr(asr_transcription.subprocess, "run", fake_run)
    monkeypatch.setattr(asr_transcription.shutil, "which", lambda _name: "ffprobe")

    assert asr_transcription._probe_has_audio(tmp_path / "中文 视频.mp4") is True


@pytest.mark.skipif(os.name != "nt", reason="Windows 中文系统 GBK 输出真机验收")
def test_real_windows_whoami_under_pythonutf8():
    env = dict(os.environ, PYTHONUTF8="1")
    completed = subprocess.run(
        [
            sys.executable,
            "-c",
            "from gw.core import trusted_local; print(trusted_local._windows_current_sid())",
        ],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=env,
        cwd=str(REPO_ROOT),
        timeout=120,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr
    assert completed.stdout.strip().startswith("S-1-")


_SUBPROCESS_CALLS = {"run", "Popen", "check_output", "check_call"}


def _is_subprocess_call(node: ast.Call) -> bool:
    func = node.func
    if not isinstance(func, ast.Attribute) or func.attr not in _SUBPROCESS_CALLS:
        return False
    target = func.value
    return (isinstance(target, ast.Name) and target.id == "subprocess") or (
        isinstance(target, ast.Attribute) and target.attr == "subprocess"
    )


def _uses_default_text_decoding(call: ast.Call) -> bool:
    kwargs = {kw.arg: kw.value for kw in call.keywords if kw.arg}
    text_mode = any(
        isinstance(kwargs.get(name), ast.Constant) and kwargs[name].value is True
        for name in ("text", "universal_newlines")
    )
    if not text_mode:
        return False
    return "errors" not in kwargs


def test_gw_subprocess_text_calls_never_use_locale_default_decoding():
    offenders: list[str] = []
    for path in sorted((REPO_ROOT / "gw").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and _is_subprocess_call(node)
                and _uses_default_text_decoding(node)
            ):
                offenders.append(f"{path.relative_to(REPO_ROOT).as_posix()}:{node.lineno}")
    assert offenders == []