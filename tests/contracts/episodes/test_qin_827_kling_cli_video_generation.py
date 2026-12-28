# -*- coding: utf-8 -*-
"""QIN-827: 可灵 CLI 接入真实视频生成（kling_cli 协议）端到端契约与故障回归。"""

from __future__ import annotations

import http.server
import json
import shutil
import socketserver
import subprocess
import sys
import textwrap
import threading
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from gw.api.app import create_app
from gw.core import cli_adapters, cli_kling, cli_profiles, cli_runtime
from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.settings import probes as provider_probes
from gw.settings.service import ProviderService
from gw.video_tasks.service import VideoTaskService
from gw.video_tasks.store import VideoTaskStore

PROJECT_ID = "prj-kling-test"
CONTEXT = {
    "project_id": PROJECT_ID,
    "canvas_id": "cv-kling-test",
    "entity_id": "ent-kling-test",
}


def _auth(name: str = "alice", role: str = "editor") -> AuthContext:
    return AuthContext(
        role=role,
        subject=f"local:{name}",
        mode="local",
        identity_domain="local_dev",
    )


def _make_real_mp4(path: Path) -> bool:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return False
    done = subprocess.run(
        [
            ffmpeg,
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=navy:s=64x64:r=10:d=0.5",
            "-an",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-movflags",
            "+faststart",
            "-y",
            str(path),
        ],
        capture_output=True,
        timeout=30,
        check=False,
    )
    return done.returncode == 0 and path.is_file()


def _start_file_server(root: Path) -> tuple[socketserver.TCPServer, str]:
    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(root), **kwargs)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
            return

    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), QuietHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def _write_fake_kling_cli(script_path: Path, state_path: Path) -> None:
    script_path.write_text(
        textwrap.dedent(
            f"""
            import json
            import sys
            import time
            from pathlib import Path

            STATE = Path({str(state_path)!r})

            def load_state():
                if STATE.is_file():
                    return json.loads(STATE.read_text(encoding="utf-8"))
                return {{}}

            def save_state(data):
                STATE.write_text(json.dumps(data), encoding="utf-8")

            args = sys.argv[1:]
            st = load_state()
            st.setdefault("invocations", []).append(args)
            save_state(st)

            if not args:
                sys.exit(2)

            cmd = args[0]
            if cmd == "who_am_i":
                if st.get("not_logged_in"):
                    print(json.dumps({{"logged_in": False}}))
                    sys.exit(0)
                print(json.dumps({{
                    "logged_in": True,
                    "display_name": "KlingTester",
                    "commands": {{
                        "text_to_video": {{
                            "models": [
                                {{
                                    "id": "kling-v2-master",
                                    "params": {{
                                        "duration": [5, 10],
                                        "aspect_ratio": ["16:9", "9:16", "1:1"]
                                    }}
                                }}
                            ]
                        }}
                    }}
                }}))
                sys.exit(0)

            if cmd == "text_to_video":
                sleep_sec = float(st.get("submit_sleep", 0))
                if sleep_sec > 0:
                    time.sleep(sleep_sec)
                mode = st.get("submit_mode", "ok")
                if mode == "exit_130":
                    sys.exit(130)
                if mode == "missing_id":
                    print(json.dumps({{"ok": True}}))
                    sys.exit(0)
                if mode == "insufficient":
                    sys.stderr.write("Error: insufficient inspiration credits Bearer secret-tok-999 13800138000\\n")
                    sys.exit(1)
                print(json.dumps({{"generationId": st.get("generation_id", "kling-gen-001")}}))
                sys.exit(0)

            if cmd == "query_task":
                q_count = int(st.get("query_count", 0)) + 1
                st["query_count"] = q_count
                save_state(st)
                seq = st.get("query_sequence") or [
                    {{"status": "submitted"}},
                    {{"status": "processing"}},
                    {{"status": "succeeded", "works": [{{"urlWithoutWatermark": st.get("artifact_url", "")}}]}}
                ]
                idx = min(q_count - 1, len(seq) - 1)
                print(json.dumps(seq[idx]))
                sys.exit(0)

            sys.exit(2)
            """
        ).strip()
        + "\n",
        encoding="utf-8",
    )


def _setup_kling_env(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    profile_id: str = "team_cn",
    region: str = "cn",
    region_mode: str = "bound",
    region_ambiguous: bool = False,
) -> tuple[Path, Path]:
    monkeypatch.setenv("GW_DATA_ROOT", str(tmp_path / "data"))
    monkeypatch.setenv("GW_ENABLE_CLI_EXECUTION", "1")
    script_path = tmp_path / "fake_kling_cli.py"
    state_path = tmp_path / "fake_kling_state.json"
    _write_fake_kling_cli(script_path, state_path)
    cwd = tmp_path / "kling_cwd"
    cwd.mkdir(parents=True, exist_ok=True)

    def fake_resolve(pid: str | None = None) -> dict[str, Any]:
        target = pid or "default"
        if state_path.is_file():
            st = json.loads(state_path.read_text(encoding="utf-8"))
            if st.get("deleted_profile") == target:
                raise CleanroomException(404, "CLI_PROFILE_NOT_FOUND", "CLI 档案不存在")
            cur_region = st.get("override_region", region)
            cur_mode = st.get("override_region_mode", region_mode)
            cur_amb = bool(st.get("override_ambiguous", region_ambiguous))
        else:
            cur_region = region
            cur_mode = region_mode
            cur_amb = region_ambiguous
        return {
            "profile_id": target,
            "kind": "default" if target == "default" else "managed",
            "region": None if target == "default" else cur_region,
            "region_mode": "inherit_installed" if target == "default" else cur_mode,
            "region_ambiguous": cur_amb,
            "source": "managed",
            "executable": sys.executable,
            "node_executable": sys.executable,
            "cli_script": str(script_path),
            "argv_prefix": [sys.executable, str(script_path)],
            "env": {"PATH": ""},
            "cwd": str(cwd),
            "managed_profiles_supported": True,
        }

    monkeypatch.setattr(cli_kling, "resolve_kling_profile_context", fake_resolve)
    monkeypatch.setattr(cli_adapters, "read_config", lambda: {"enabled": True})
    monkeypatch.setattr(cli_runtime, "cli_execution_enabled", lambda: True)

    ProviderService().replace(
        [
            {
                "id": "kling-prod",
                "name": "可灵生产账号",
                "protocol": "kling",
                "base_url": "",
                "video_protocol": "kling_cli",
                "video_models": ["kling-v2-master"],
                "cli_profile_id": profile_id,
            }
        ],
        1,
    )
    return script_path, state_path


def _make_service(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    allow_private: bool = True,
) -> tuple[VideoTaskService, AuthContext]:
    from gw.video_tasks import service as video_service_module

    ctx = _auth()
    store = VideoTaskStore(tmp_path / "video")
    service = VideoTaskService(store, allow_private_artifacts_for_test=allow_private)
    service._validate_context = lambda *_args: None
    owner = service.actor(ctx)
    monkeypatch.setattr(
        video_service_module.default_projects_service,
        "_get_source_owner_key",
        lambda *_args: owner,
    )
    store.register_project_owner(PROJECT_ID, owner, owner)
    return service, ctx


def _wait_job(
    service: VideoTaskService, job_id: str, ctx: AuthContext, timeout: float = 15.0
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        view = service.get_job(job_id, ctx)
        if view["status"] in {"succeeded", "failed", "cancelled", "interrupted"}:
            return view
        time.sleep(0.05)
    return service.get_job(job_id, ctx)


def test_put_providers_cli_profile_governance_and_probe_503(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.setenv("GW_DATA_ROOT", str(tmp_path / "data"))
    app = create_app()
    client = TestClient(app)

    kling_item = {
        "id": "kling-cn",
        "name": "可灵 CN",
        "protocol": "kling",
        "base_url": "",
        "video_protocol": "kling_cli",
        "video_models": ["kling-v2-master"],
        "cli_profile_id": "team_cn",
    }

    # editor 新增非默认 cli_profile_id 被 403 拦截
    editor_headers = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
    admin_headers = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin"}
    r_editor = client.put(
        "/api/providers?expected_version=1",
        json=[kling_item],
        headers=editor_headers,
    )
    assert r_editor.status_code == 403

    # admin 允许保存非默认 cli_profile_id
    r_admin = client.put(
        "/api/providers?expected_version=1",
        json=[kling_item],
        headers=admin_headers,
    )
    assert r_admin.status_code == 200
    rev = r_admin.json()["revision"]

    # editor 变更已有 cli_profile_id 再次被 403 拦截
    changed = {**kling_item, "cli_profile_id": "team_global"}
    r_editor_change = client.put(
        f"/api/providers?expected_version={rev}",
        json=[changed],
        headers=editor_headers,
    )
    assert r_editor_change.status_code == 403

    # probes.fetch_models 对 kling 返回 503 PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED
    with pytest.raises(CleanroomException) as exc:
        provider_probes.fetch_models({"protocol": "kling", "provider_id": "kling-cn"})
    assert exc.value.status_code == 503
    assert exc.value.code == "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED"


def test_kling_cli_end_to_end_generation_and_leading_dash_prompt(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    mp4_path = media_dir / "sample.mp4"
    if not _make_real_mp4(mp4_path):
        pytest.skip("本机未安装 ffmpeg，跳过真实 MP4 生成校验")

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path = _setup_kling_env(tmp_path, monkeypatch)
        state_path.write_text(
            json.dumps({"artifact_url": f"{base_url}/sample.mp4"}), encoding="utf-8"
        )
        service, ctx = _make_service(tmp_path, monkeypatch, allow_private=True)
        try:
            job = service.create_generation(
                {
                    "prompt": "--dangerous-flag 蓝天白云航拍",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
                "idem-kling-e2e-1",
                ctx,
            )
            final = _wait_job(service, job["job_id"], ctx)
            assert final["status"] == "succeeded", final
            raw_row = service.store.get_by_id(job["job_id"])
            assert raw_row["upstream_task_id"] == "kling-gen-001"
            assert final["media"]["width"] == 64
            assert final["media"]["height"] == 64

            # 验证前导 `-` prompt 以 `--prompt=...` 安全传入，且轮询经过 submitted->processing->succeeded
            st = json.loads(state_path.read_text(encoding="utf-8"))
            submit_calls = [c for c in st["invocations"] if c and c[0] == "text_to_video"]
            assert len(submit_calls) == 1
            assert "--prompt=--dangerous-flag 蓝天白云航拍" in submit_calls[0]
            assert st["query_count"] == 3
        finally:
            service.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_preflight_blocks_ambiguous_float_duration_and_ratio(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path = _setup_kling_env(tmp_path, monkeypatch)
    service, ctx = _make_service(tmp_path, monkeypatch)
    try:
        # 浮点时长 5.5 禁止静默取整，422 拦截且零提交
        with pytest.raises(CleanroomException) as exc_dur:
            service.create_generation(
                {
                    "prompt": "test",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5.5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
                "idem-kling-dur",
                ctx,
            )
        assert exc_dur.value.status_code == 422
        assert exc_dur.value.code == "VIDEO_MODEL_UNSUPPORTED"

        # region_ambiguous=True 阻断并提示切换托管档案
        state_path.write_text(json.dumps({"override_ambiguous": True}), encoding="utf-8")
        with pytest.raises(CleanroomException) as exc_amb:
            service.create_generation(
                {
                    "prompt": "test",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
                "idem-kling-amb",
                ctx,
            )
        assert exc_amb.value.code == "VIDEO_PROVIDER_MISCONFIGURED"

        # 验证全程未触发 text_to_video（零扣费）
        st = json.loads(state_path.read_text(encoding="utf-8"))
        assert not any(c and c[0] == "text_to_video" for c in st.get("invocations", []))
    finally:
        service.shutdown()


@pytest.mark.parametrize("submit_mode", ["exit_130", "missing_id"])
def test_kling_cli_submit_unknown_result_marks_interrupted_no_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, submit_mode: str
):
    _, state_path = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_mode": submit_mode}), encoding="utf-8")
    service, ctx = _make_service(tmp_path, monkeypatch)
    try:
        job = service.create_generation(
            {
                "prompt": "unknown result check",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
            f"idem-kling-{submit_mode}",
            ctx,
        )
        final = _wait_job(service, job["job_id"], ctx)
        assert final["status"] == "interrupted"
        assert final["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
        assert final["result_unknown"] is True
        st = json.loads(state_path.read_text(encoding="utf-8"))
        assert len([c for c in st["invocations"] if c and c[0] == "text_to_video"]) == 1
    finally:
        service.shutdown()


def test_kling_cli_set_upstream_task_exception_marks_interrupted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_mode": "ok"}), encoding="utf-8")
    service, ctx = _make_service(tmp_path, monkeypatch)
    monkeypatch.setattr(
        service.store,
        "set_upstream_task",
        lambda *_a, **_kw: (_ for _ in ()).throw(OSError("disk full")),
    )
    try:
        job = service.create_generation(
            {
                "prompt": "db write failure",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
            "idem-kling-db-fail",
            ctx,
        )
        final = _wait_job(service, job["job_id"], ctx)
        assert final["status"] == "interrupted"
        assert final["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
        assert final["result_unknown"] is True
    finally:
        service.shutdown()


def test_kling_cli_ssrf_no_fallback_and_non_mp4_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    bad_file = media_dir / "fake.mp4"
    bad_file.write_bytes(b"not a real mp4 file")

    server, base_url = _start_file_server(media_dir)
    try:
        # 1) allow_private=False: urlWithoutWatermark 指向回环被拦截，绝不回落 works[].url
        _, state_path = _setup_kling_env(tmp_path, monkeypatch)
        state_path.write_text(
            json.dumps(
                {
                    "query_sequence": [
                        {
                            "status": "succeeded",
                            "works": [
                                {
                                    "urlWithoutWatermark": f"{base_url}/fake.mp4",
                                    "url": "https://example.invalid/watermarked.mp4",
                                }
                            ],
                        }
                    ]
                }
            ),
            encoding="utf-8",
        )
        service_prod, ctx = _make_service(tmp_path, monkeypatch, allow_private=False)
        try:
            job = service_prod.create_generation(
                {
                    "prompt": "ssrf check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
                "idem-kling-ssrf",
                ctx,
            )
            final = _wait_job(service_prod, job["job_id"], ctx)
            assert final["status"] == "failed"
            assert final["error"]["code"] == "VIDEO_PROVIDER_RESPONSE_INVALID"
        finally:
            service_prod.shutdown()

        # 2) allow_private=True: 下载非 MP4 文件触发 _probe 校验失败 VIDEO_PROVIDER_RESPONSE_INVALID
        service_dev, ctx2 = _make_service(tmp_path / "s2", monkeypatch, allow_private=True)
        try:
            job2 = service_dev.create_generation(
                {
                    "prompt": "non mp4 check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
                "idem-kling-bad-mp4",
                ctx2,
            )
            final2 = _wait_job(service_dev, job2["job_id"], ctx2)
            assert final2["status"] == "failed"
            assert final2["error"]["code"] == "VIDEO_PROVIDER_RESPONSE_INVALID"
        finally:
            service_dev.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_restart_recovery_and_deleted_profile_marks_interrupted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path = _setup_kling_env(tmp_path, monkeypatch)
    service, ctx = _make_service(tmp_path, monkeypatch)
    try:
        # 构造一条已拿到 upstream_task_id 的运行中任务，模拟重启前档案已被删除
        row, _ = service.store.create_job(
            actor=service.actor(ctx),
            operation="video-generation",
            key="idem-kling-recover-del",
            request={
                "prompt": "recover test",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5.0,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
                "_cli_video_protocol": "kling_cli",
                "_cli_profile_id": "team_cn",
                "_cli_region": "cn",
                "_cli_region_mode": "bound",
            },
            project_id=PROJECT_ID,
            canvas_id=CONTEXT["canvas_id"],
            entity_id=CONTEXT["entity_id"],
            provider_id="kling-prod",
            model="kling-v2-master",
        )
        service.store.mark_running(row["job_id"])
        assert service.store.begin_remote_create(row["job_id"]) is True
        assert service.store.set_upstream_task(row["job_id"], "kling-gen-recover-1") is True
        state_path.write_text(json.dumps({"deleted_profile": "team_cn"}), encoding="utf-8")

        service._run_generation(
            service.store.get_by_id(row["job_id"]),
            json.loads(service.store.get_by_id(row["job_id"])["request_json"]),
        )
        after = service.get_job(row["job_id"], ctx)
        assert after["status"] == "interrupted"
        assert after["error"]["code"] == "VIDEO_PROVIDER_CREDENTIALS_MISSING"
        assert service.store.get_by_id(row["job_id"])["upstream_task_id"] == "kling-gen-recover-1"
    finally:
        service.shutdown()


def test_kling_cli_cancel_kills_process_and_error_sanitization(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # 验证错误脱敏与灵感值余额映射
    sanitized_balance = cli_kling._sanitize_kling_error(
        "Bearer secret-123 insufficient balance 13912345678 /Users/alice/kling.log"
    )
    assert "灵感值" in sanitized_balance
    assert "secret-123" not in sanitized_balance
    assert "13912345678" not in sanitized_balance

    sanitized_generic = cli_kling._sanitize_kling_error(
        "Failed with Bearer abc.def.ghi phone 13912345678 at C:\\Users\\alice\\secret.json"
    )
    assert "abc.def.ghi" not in sanitized_generic
    assert "13912345678" not in sanitized_generic
    assert "C:\\Users\\alice" not in sanitized_generic

    # 验证 cancel() 能立即终止正在运行的 submit 子进程
    _, state_path = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_sleep": 10.0}), encoding="utf-8")
    service, ctx = _make_service(tmp_path, monkeypatch)
    try:
        job = service.create_generation(
            {
                "prompt": "cancel during submit",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
            "idem-kling-cancel-1",
            ctx,
        )
        # 等待子进程注册
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            with service._lock:
                if job["job_id"] in service._active_processes:
                    break
            time.sleep(0.05)
        t0 = time.monotonic()
        cancelled = service.cancel(job["job_id"], ctx)
        assert cancelled["status"] == "canceled"
        assert time.monotonic() - t0 < 5.0
    finally:
        service.shutdown()
        # 验证 shutdown 幂等
        service.shutdown()


def test_kling_cli_l2_lock_busy_blocks_submit_and_backs_off_poll(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path = _setup_kling_env(tmp_path, monkeypatch)
    ctx_kling = cli_kling.resolve_kling_generation_context("team_cn")
    lease = cli_profiles.try_acquire_profile_lock("kling", "team_cn", op="other")
    assert lease is not None
    try:
        with pytest.raises(CleanroomException) as exc:
            cli_kling.kling_submit_video(
                ctx_kling,
                model="kling-v2-master",
                prompt="busy test",
                duration=5,
                aspect_ratio="16:9",
            )
        assert exc.value.status_code == 409
        assert exc.value.code == "CLI_PROFILE_BUSY"

        with pytest.raises(CleanroomException) as exc_q:
            cli_kling.kling_query_task(ctx_kling, "kling-gen-001")
        assert exc_q.value.status_code == 409
        assert exc_q.value.code == "CLI_PROFILE_BUSY"
    finally:
        lease.release()
