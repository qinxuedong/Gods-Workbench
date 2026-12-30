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
from gw.video_tasks import routes as video_routes
from gw.video_tasks.service import VideoTaskService
from gw.video_tasks.store import VideoTaskStore

PROJECT_ID = "prj-kling-test"
CONTEXT = {
    "project_id": PROJECT_ID,
    "canvas_id": "cv-kling-test",
    "entity_id": "ent-kling-test",
}
EDITOR_HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}
ADMIN_HEADERS = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin"}
MINIMAL_MP4_BYTES = (
    b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2mp41"
    b"\x00\x00\x00\x08free\x00\x00\x00\x08mdat"
)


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
    done = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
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


def _prepare_mp4_fixture(path: Path, monkeypatch: pytest.MonkeyPatch) -> bool:
    """优先生成真实 MP4；无 ffmpeg 环境写入合法 ISO BMFF 头部并仅放行 _probe 元数据解析。"""
    if _make_real_mp4(path):
        return True
    path.write_bytes(MINIMAL_MP4_BYTES)
    orig_has_mp4 = VideoTaskService._has_mp4_header

    def _stub_probe(p: Path, *, require_mp4_container: bool = False) -> dict[str, Any]:
        if require_mp4_container and not orig_has_mp4(p):
            raise CleanroomException(
                502, "VIDEO_PROVIDER_RESPONSE_INVALID", "下载的视频产物不是合法 MP4 文件"
            )
        return {
            "width": 64,
            "height": 64,
            "duration_seconds": 0.5,
            "video_codec": "h264",
        }

    monkeypatch.setattr(VideoTaskService, "_probe", staticmethod(_stub_probe))
    return False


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
    """严格模拟官方 @klingai/cli-cn@0.5.13 契约的假 CLI 子进程。"""
    script_path.write_text(
        textwrap.dedent(
            f"""
            import json
            import os
            import sys
            import time
            from pathlib import Path

            if hasattr(sys.stdout, "reconfigure"):
                sys.stdout.reconfigure(encoding="utf-8")
            if hasattr(sys.stderr, "reconfigure"):
                sys.stderr.reconfigure(encoding="utf-8")

            STATE = Path({str(state_path)!r})
            DECLARED_T2V_FLAGS = {{"model", "duration", "aspectRatio", "aspect_ratio", "prompt"}}

            def load_state():
                if STATE.is_file():
                    return json.loads(STATE.read_text(encoding="utf-8"))
                return {{}}

            def save_state(data):
                STATE.write_text(json.dumps(data), encoding="utf-8")

            args = sys.argv[1:]
            st = load_state()
            st.setdefault("invocations", []).append(args)
            st.setdefault("traces", []).append({{
                "argv": args,
                "cwd": os.getcwd(),
                "profile_marker": os.environ.get("KLING_PROFILE_MARKER", ""),
            }})
            save_state(st)

            if not args:
                sys.stderr.write("Usage: kling <command>\\n")
                sys.exit(2)

            cmd = args[0]
            if cmd == "who_am_i":
                if st.get("not_logged_in"):
                    print(json.dumps({{"ok": False, "status": 401, "body": {{"logged_in": False}}}}))
                    sys.exit(0)
                print(json.dumps({{
                    "ok": True,
                    "status": 200,
                    "body": {{
                        "user": {{"display_name": "KlingTester"}},
                        "availableModels": {{
                            "text_to_video": [
                                {{
                                    "model": "kling-v2-master",
                                    "arguments": [
                                        {{
                                            "name": "duration",
                                            "required": False,
                                            "default": "5",
                                            "allowedValues": ["5", "10"]
                                        }},
                                        {{
                                            "name": "aspectRatio",
                                            "required": False,
                                            "default": "16:9",
                                            "allowedValues": st.get("allowed_ratios", ["16:9", "9:16", "1:1"])
                                        }},
                                        {{
                                            "name": "prompt",
                                            "required": True
                                        }}
                                    ]
                                }}
                            ]
                        }}
                    }}
                }}))
                sys.exit(0)

            if cmd == "text_to_video":
                # 严格执行官方 matchDeclaredArguments：拒绝 --aspect-ratio 与裸 -- 位置参数（官方 exit 1）
                for tok in args[1:]:
                    if tok == "--":
                        sys.stderr.write("位置参数过多：--；尚未执行操作。\\n")
                        sys.exit(1)
                    if not tok.startswith("--") or "=" not in tok:
                        sys.stderr.write(f"位置参数过多：{{tok}}；尚未执行操作。\\n")
                        sys.exit(1)
                    flag_name = tok[2:].split("=", 1)[0]
                    if flag_name not in DECLARED_T2V_FLAGS:
                        sys.stderr.write(
                            f"未知选项 --{{flag_name}}；尚未执行操作。模型 kling-v2-master 声明的生成参数: duration, aspectRatio\\n"
                        )
                        sys.exit(1)

                sleep_sec = float(st.get("submit_sleep", 0))
                if sleep_sec > 0:
                    time.sleep(sleep_sec)
                mode = st.get("submit_mode", "ok")
                if mode == "exit_3_unknown":
                    print(json.dumps({{
                        "ok": False,
                        "status": 0,
                        "submissionStatus": "unknown",
                        "retryable": False,
                        "error": "network timeout after request sent"
                    }}))
                    sys.exit(3)
                if mode == "exit_3_submitted":
                    print(json.dumps({{
                        "ok": False,
                        "status": 502,
                        "submissionStatus": "submitted",
                        "retryable": False,
                        "body": {{"generationId": st.get("generation_id", "kling-gen-rc3")}}
                    }}))
                    sys.exit(3)
                if mode == "exit_130":
                    sys.exit(130)
                if mode == "missing_id":
                    print(json.dumps({{"ok": True, "status": 200, "body": {{}}}}))
                    sys.exit(0)
                if mode == "insufficient":
                    sys.stderr.write("Error: insufficient inspiration credits Bearer secret-tok-999 13800138000\\n")
                    sys.exit(1)
                print(json.dumps({{
                    "ok": True,
                    "status": 200,
                    "body": {{"generationId": st.get("generation_id", "kling-gen-001")}}
                }}))
                sys.exit(0)

            if cmd == "query_tasks":
                if len(args) < 2 or args[1].startswith("-"):
                    bad_arg = args[1] if len(args) >= 2 else ""
                    sys.stderr.write(
                        f"未知选项 {{bad_arg}}；尚未执行操作。\\ngenerationId 必须作为位置参数：kling query_tasks <generationId> --poll 60\\n"
                    )
                    sys.exit(1)
                if st.get("query_contract_error"):
                    sys.stderr.write(
                        "未知选项 --bad；尚未执行操作。\\ngenerationId 必须作为位置参数：kling query_tasks <generationId> --poll 60\\n"
                    )
                    sys.exit(1)
                if st.get("query_business_reject"):
                    print(json.dumps({{
                        "ok": False,
                        "status": 400,
                        "body": {{
                            "code": "TASK_NOT_FOUND",
                            "message": st.get(
                                "query_business_reject_message",
                                "generation task not found",
                            ),
                        }},
                    }}))
                    sys.exit(1)
                transient_left = int(st.get("query_transient_remaining", 0))
                if transient_left > 0:
                    st["query_transient_remaining"] = transient_left - 1
                    save_state(st)
                    sys.stderr.write("Error: ECONNRESET socket hang up\\n")
                    sys.exit(1)
                query_sleep = float(st.get("query_sleep", 0))
                if query_sleep > 0:
                    time.sleep(query_sleep)
                q_count = int(st.get("query_count", 0)) + 1
                st["query_count"] = q_count
                save_state(st)
                seq = st.get("query_sequence") or [
                    {{"status": "submitted"}},
                    {{"status": "processing"}},
                    {{"status": "succeeded", "works": [{{"urlWithoutWatermark": st.get("artifact_url", "")}}]}}
                ]
                idx = min(q_count - 1, len(seq) - 1)
                print(json.dumps({{
                    "ok": True,
                    "status": 200,
                    "body": seq[idx]
                }}))
                sys.exit(0)

            sys.stderr.write(f"Unknown command: {{cmd}}\\n")
            sys.exit(1)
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
) -> tuple[Path, Path, Path]:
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
            "env": {"PATH": "", "KLING_PROFILE_MARKER": target},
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
    return script_path, state_path, cwd


def _make_service_and_client(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    allow_private: bool = True,
    store: VideoTaskStore | None = None,
) -> tuple[VideoTaskService, TestClient, AuthContext]:
    from gw.video_tasks import service as video_service_module

    ctx = _auth()
    task_store = store or VideoTaskStore(tmp_path / "video")
    service = VideoTaskService(
        task_store, allow_private_artifacts_for_test=allow_private
    )
    service._validate_context = lambda *_args: None
    owner = service.actor(ctx)
    monkeypatch.setattr(
        video_service_module.default_projects_service,
        "_get_source_owner_key",
        lambda *_args: owner,
    )
    task_store.register_project_owner(PROJECT_ID, owner, owner)
    monkeypatch.setattr(video_routes, "get_video_service", lambda: service)
    monkeypatch.setattr(video_routes, "_read_context", lambda *_args: ctx)
    monkeypatch.setattr(video_routes, "require_edit_access", lambda *_args: ctx)
    client = TestClient(create_app())
    return service, client, ctx


def _wait_job_http(
    client: TestClient, job_id: str, timeout: float = 15.0
) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        resp = client.get(f"/api/video-tasks/{job_id}", headers=EDITOR_HEADERS)
        assert resp.status_code == 200, resp.text
        last = resp.json()
        if last["status"] in {"succeeded", "failed", "canceled", "cancelled", "interrupted"}:
            return last
        time.sleep(0.05)
    return last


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

    r_editor = client.put(
        "/api/providers?expected_version=1",
        json=[kling_item],
        headers=EDITOR_HEADERS,
    )
    assert r_editor.status_code == 403

    r_admin = client.put(
        "/api/providers?expected_version=1",
        json=[kling_item],
        headers=ADMIN_HEADERS,
    )
    assert r_admin.status_code == 200
    rev = r_admin.json()["revision"]

    changed = {**kling_item, "cli_profile_id": "team_global"}
    r_editor_change = client.put(
        f"/api/providers?expected_version={rev}",
        json=[changed],
        headers=EDITOR_HEADERS,
    )
    assert r_editor_change.status_code == 403

    with pytest.raises(CleanroomException) as exc:
        provider_probes.fetch_models({"protocol": "kling", "provider_id": "kling-cn"})
    assert exc.value.status_code == 503
    assert exc.value.code == "PROVIDER_MODEL_DISCOVERY_NOT_INTEGRATED"


def test_kling_cli_testclient_end_to_end_and_official_contract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    mp4_path = media_dir / "sample.mp4"
    _prepare_mp4_fixture(mp4_path, monkeypatch)

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path, expected_cwd = _setup_kling_env(tmp_path, monkeypatch)
        state_path.write_text(
            json.dumps({"artifact_url": f"{base_url}/sample.mp4"}), encoding="utf-8"
        )
        service, client, _ = _make_service_and_client(
            tmp_path, monkeypatch, allow_private=True
        )
        try:
            resp = client.post(
                "/api/video-tasks",
                headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-e2e-http"},
                json={
                    "prompt": "--dangerous-flag 蓝天白云航拍",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
            )
            assert resp.status_code == 202, resp.text
            job = resp.json()
            final = _wait_job_http(client, job["job_id"])
            assert final["status"] == "succeeded", final
            raw_row = service.store.get_by_id(job["job_id"])
            assert raw_row["upstream_task_id"] == "kling-gen-001"
            assert final["media"]["width"] == 64
            assert final["media"]["height"] == 64

            # 验证受保护 /content 端点可正常回读
            content_resp = client.get(
                f"/api/video-tasks/{job['job_id']}/content", headers=EDITOR_HEADERS
            )
            assert content_resp.status_code == 200
            assert content_resp.headers["content-type"] == "video/mp4"

            # 校验真实子进程 argv、cwd、env 与去重 who_am_i
            st = json.loads(state_path.read_text(encoding="utf-8"))
            who_calls = [t for t in st["traces"] if t["argv"] == ["who_am_i"]]
            assert len(who_calls) == 1
            submit_traces = [
                t for t in st["traces"] if t["argv"] and t["argv"][0] == "text_to_video"
            ]
            assert len(submit_traces) == 1
            assert submit_traces[0]["argv"] == [
                "text_to_video",
                "--model=kling-v2-master",
                "--duration=5",
                "--aspectRatio=16:9",
                "--prompt=--dangerous-flag 蓝天白云航拍",
            ]
            assert Path(submit_traces[0]["cwd"]).resolve() == expected_cwd.resolve()
            assert submit_traces[0]["profile_marker"] == "team_cn"

            query_traces = [
                t for t in st["traces"] if t["argv"] and t["argv"][0] == "query_tasks"
            ]
            assert len(query_traces) == 3
            assert all(t["argv"] == ["query_tasks", "kling-gen-001"] for t in query_traces)
        finally:
            service.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_preflight_blocks_float_out_of_range_ratio_and_ambiguous_via_http(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
    service, client, _ = _make_service_and_client(tmp_path, monkeypatch)
    try:
        # 1) 浮点时长 5.5 禁止静默取整
        r_float = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-float"},
            json={
                "prompt": "test",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5.5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert r_float.status_code == 422
        assert r_float.json()["detail"]["code"] == "VIDEO_MODEL_UNSUPPORTED"

        # 2) 超范围整数时长 99（基于官方 arguments[].allowedValues=["5","10"]）
        r_range = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-dur-99"},
            json={
                "prompt": "test",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 99,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert r_range.status_code == 422
        assert r_range.json()["detail"]["code"] == "VIDEO_MODEL_UNSUPPORTED"

        # 3) 超范围宽高比（模型仅声明 ["16:9", "1:1"]，提交 "9:16" 触发 422 VIDEO_ASPECT_RATIO_UNSUPPORTED）
        state_path.write_text(
            json.dumps({"allowed_ratios": ["16:9", "1:1"]}), encoding="utf-8"
        )
        r_ratio = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-ratio"},
            json={
                "prompt": "test",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "9:16",
                "production_context": dict(CONTEXT),
            },
        )
        assert r_ratio.status_code == 422
        assert r_ratio.json()["detail"]["code"] == "VIDEO_ASPECT_RATIO_UNSUPPORTED"

        # 直接验证模型级 21:9 也会被 validate_and_build_submit_args 拦截
        schema = cli_kling.kling_get_text_to_video_schema("team_cn", "kling-v2-master")
        with pytest.raises(CleanroomException) as exc_21_9:
            cli_kling.validate_and_build_submit_args(
                model="kling-v2-master",
                prompt="test",
                duration=5,
                aspect_ratio="21:9",
                model_schema=schema,
            )
        assert exc_21_9.value.code == "VIDEO_ASPECT_RATIO_UNSUPPORTED"

        # 4) region_ambiguous=True 阻断并提示切换托管档案
        state_path.write_text(json.dumps({"override_ambiguous": True}), encoding="utf-8")
        r_amb = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-amb"},
            json={
                "prompt": "test",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert r_amb.status_code == 503
        assert r_amb.json()["detail"]["code"] == "VIDEO_PROVIDER_MISCONFIGURED"

        # 校验全程零提交（零扣费）
        st = json.loads(state_path.read_text(encoding="utf-8"))
        assert not any(c and c[0] == "text_to_video" for c in st.get("invocations", []))
    finally:
        service.shutdown()


@pytest.mark.parametrize("submit_mode", ["exit_3_unknown", "exit_130", "missing_id"])
def test_kling_cli_submit_unknown_result_marks_interrupted_no_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, submit_mode: str
):
    _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_mode": submit_mode}), encoding="utf-8")
    service, client, _ = _make_service_and_client(tmp_path, monkeypatch)
    try:
        resp = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": f"idem-kling-{submit_mode}"},
            json={
                "prompt": "unknown result check",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp.status_code == 202
        final = _wait_job_http(client, resp.json()["job_id"])
        assert final["status"] == "interrupted"
        assert final["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
        assert final["result_unknown"] is True
        st = json.loads(state_path.read_text(encoding="utf-8"))
        assert len([c for c in st["invocations"] if c and c[0] == "text_to_video"]) == 1
    finally:
        service.shutdown()


def test_kling_cli_submit_rc3_submitted_with_generation_id_resumes_polling(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """官方退出码 3 且 submissionStatus=submitted 带合法 generationId 时承接轮询防孤儿扣费。"""
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    mp4_path = media_dir / "sample.mp4"
    _prepare_mp4_fixture(mp4_path, monkeypatch)

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
        state_path.write_text(
            json.dumps(
                {
                    "submit_mode": "exit_3_submitted",
                    "generation_id": "kling-gen-rc3",
                    "artifact_url": f"{base_url}/sample.mp4",
                }
            ),
            encoding="utf-8",
        )
        service, client, _ = _make_service_and_client(
            tmp_path, monkeypatch, allow_private=True
        )
        try:
            resp = client.post(
                "/api/video-tasks",
                headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-rc3-sub"},
                json={
                    "prompt": "rc3 submitted check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
            )
            assert resp.status_code == 202
            final = _wait_job_http(client, resp.json()["job_id"])
            assert final["status"] == "succeeded", final
            raw_row = service.store.get_by_id(resp.json()["job_id"])
            assert raw_row["upstream_task_id"] == "kling-gen-rc3"
        finally:
            service.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_insufficient_credits_and_query_contract_error_fail_fast(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_mode": "insufficient"}), encoding="utf-8")
    service, client, _ = _make_service_and_client(tmp_path, monkeypatch)
    try:
        resp = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-insuff"},
            json={
                "prompt": "credits check",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp.status_code == 202
        final = _wait_job_http(client, resp.json()["job_id"])
        assert final["status"] == "failed"
        assert final["error"]["code"] == "VIDEO_PROVIDER_FAILED"
        assert "灵感值" in final["error"]["message"]
        assert "secret-tok-999" not in final["error"]["message"]
        assert "13800138000" not in final["error"]["message"]

        # 查询阶段遇到官方中文参数契约错误（exit 1 + stderr 未知选项）立即标 failed，不死等 30 分钟
        state_path.write_text(
            json.dumps({"submit_mode": "ok", "query_contract_error": True}),
            encoding="utf-8",
        )
        resp2 = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-qerr"},
            json={
                "prompt": "query contract fail fast",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp2.status_code == 202
        final2 = _wait_job_http(client, resp2.json()["job_id"], timeout=8.0)
        assert final2["status"] == "failed"
        assert final2["error"]["code"] == "VIDEO_PROVIDER_FAILED"
        assert "未知选项" in final2["error"]["message"]

        # 查询阶段 stdout 返回 {"ok": false, "status": 400, "body": ...} 业务拒绝（stderr 空、exit 1）立即标 failed
        state_path.write_text(
            json.dumps({"submit_mode": "ok", "query_business_reject": True}),
            encoding="utf-8",
        )
        resp3 = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-qbiz400"},
            json={
                "prompt": "query business 400 fail fast",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp3.status_code == 202
        final3 = _wait_job_http(client, resp3.json()["job_id"], timeout=8.0)
        assert final3["status"] == "failed"
        assert final3["error"]["code"] == "VIDEO_PROVIDER_FAILED"
        assert "generation task not found" in final3["error"]["message"]
    finally:
        service.shutdown()


def test_kling_cli_poll_official_pending_queuing_succeed_and_transient_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """官方 query_tasks 进行中态 pending/queuing/queueing 持续轮询、临时网络错误退避重试、成功态 succeed 正常下载发布。"""
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    mp4_path = media_dir / "official_succeed.mp4"
    _prepare_mp4_fixture(mp4_path, monkeypatch)

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
        artifact_url = f"{base_url}/official_succeed.mp4"
        state_path.write_text(
            json.dumps(
                {
                    "submit_mode": "ok",
                    "generation_id": "kling-gen-succeed-01",
                    "query_transient_remaining": 1,
                    "query_sequence": [
                        {"status": "pending"},
                        {"status": "queuing"},
                        {"status": "queueing"},
                        {
                            "status": "succeed",
                            "works": [{"urlWithoutWatermark": artifact_url}],
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )
        service, client, _ = _make_service_and_client(
            tmp_path, monkeypatch, allow_private=True
        )
        try:
            resp = client.post(
                "/api/video-tasks",
                headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-succeed"},
                json={
                    "prompt": "official status enum check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
            )
            assert resp.status_code == 202, resp.text
            final = _wait_job_http(client, resp.json()["job_id"], timeout=25.0)
            assert final["status"] == "succeeded", final
            assert final["media"]["width"] == 64
            assert final["media"]["height"] == 64
            st = json.loads(state_path.read_text(encoding="utf-8"))
            assert st["query_transient_remaining"] == 0
            assert st["query_count"] >= 4
        finally:
            service.shutdown()
    finally:
        server.shutdown()
        server.server_close()


def test_kling_cli_set_upstream_task_exception_marks_interrupted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_mode": "ok"}), encoding="utf-8")
    service, client, _ = _make_service_and_client(tmp_path, monkeypatch)
    monkeypatch.setattr(
        service.store,
        "set_upstream_task",
        lambda *_a, **_kw: (_ for _ in ()).throw(OSError("disk full")),
    )
    try:
        resp = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-db-fail"},
            json={
                "prompt": "db write failure",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp.status_code == 202
        final = _wait_job_http(client, resp.json()["job_id"])
        assert final["status"] == "interrupted"
        assert final["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
        assert final["result_unknown"] is True
    finally:
        service.shutdown()


def test_kling_cli_ssrf_no_fallback_and_non_mp4_rejected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """SSRF 拒绝无水印 URL 不回落；非 MP4 产物即便无 ffprobe 也稳定返回 VIDEO_PROVIDER_RESPONSE_INVALID。"""
    from gw.video_tasks import service as video_service_module

    media_dir = tmp_path / "media"
    media_dir.mkdir()
    bad_file = media_dir / "fake.mp4"
    bad_file.write_bytes(b"not a real mp4 file")

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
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
        service_prod, client_prod, _ = _make_service_and_client(
            tmp_path, monkeypatch, allow_private=False
        )
        try:
            resp = client_prod.post(
                "/api/video-tasks",
                headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-ssrf"},
                json={
                    "prompt": "ssrf check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
            )
            assert resp.status_code == 202
            final = _wait_job_http(client_prod, resp.json()["job_id"])
            assert final["status"] == "failed"
            assert final["error"]["code"] == "VIDEO_PROVIDER_RESPONSE_INVALID"
        finally:
            service_prod.shutdown()

        # 显式模拟无 ffprobe 的干净 CI 环境，非 MP4 仍须精确返回 VIDEO_PROVIDER_RESPONSE_INVALID
        monkeypatch.setattr(
            video_service_module,
            "resolve_ffmpeg_tool",
            lambda _name: type("R", (), {"path": None})(),
        )
        service_dev, client_dev, _ = _make_service_and_client(
            tmp_path / "s2", monkeypatch, allow_private=True
        )
        try:
            resp2 = client_dev.post(
                "/api/video-tasks",
                headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-bad-mp4"},
                json={
                    "prompt": "non mp4 check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
            )
            assert resp2.status_code == 202
            final2 = _wait_job_http(client_dev, resp2.json()["job_id"])
            assert final2["status"] == "failed"
            assert final2["error"]["code"] == "VIDEO_PROVIDER_RESPONSE_INVALID"
        finally:
            service_dev.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_cold_start_recovery_via_new_service_instance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """AC5: 实例化新 VideoTaskService 触发真实 recoverable() 冷启动恢复扫描。"""
    from gw.video_tasks import service as video_service_module

    media_dir = tmp_path / "media"
    media_dir.mkdir()
    mp4_path = media_dir / "recovered.mp4"
    _prepare_mp4_fixture(mp4_path, monkeypatch)

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
        ctx = _auth()
        store = VideoTaskStore(tmp_path / "video_cold")
        owner = VideoTaskService.actor(ctx)
        monkeypatch.setattr(
            video_service_module.default_projects_service,
            "_get_source_owner_key",
            lambda *_args: owner,
        )
        store.register_project_owner(PROJECT_ID, owner, owner)

        # 任务 A：已派发远端创建但无 upstream_task_id -> 重启标 interrupted(result_unknown=True) 绝不重提
        row_unknown, _ = store.create_job(
            actor=owner,
            operation="video-generation",
            key="idem-cold-unknown",
            request={
                "prompt": "cold unknown",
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
        store.mark_running(row_unknown["job_id"])
        assert store.begin_remote_create(row_unknown["job_id"]) is True

        # 任务 B：有 upstream_task_id 但原档案已被删 -> 重启标 interrupted 并保留 upstream_task_id
        row_deleted, _ = store.create_job(
            actor=owner,
            operation="video-generation",
            key="idem-cold-deleted",
            request={
                "prompt": "cold deleted profile",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5.0,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
                "_cli_video_protocol": "kling_cli",
                "_cli_profile_id": "deleted_prof",
                "_cli_region": "cn",
                "_cli_region_mode": "bound",
            },
            project_id=PROJECT_ID,
            canvas_id=CONTEXT["canvas_id"],
            entity_id=CONTEXT["entity_id"],
            provider_id="kling-prod",
            model="kling-v2-master",
        )
        store.mark_running(row_deleted["job_id"])
        assert store.begin_remote_create(row_deleted["job_id"]) is True
        assert store.set_upstream_task(row_deleted["job_id"], "kling-gen-del-1") is True

        # 任务 C：有 upstream_task_id 且原档案仍在 -> 重启按快照继续轮询直至 succeeded
        row_resume, _ = store.create_job(
            actor=owner,
            operation="video-generation",
            key="idem-cold-resume",
            request={
                "prompt": "cold resume",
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
        store.mark_running(row_resume["job_id"])
        assert store.begin_remote_create(row_resume["job_id"]) is True
        assert store.set_upstream_task(row_resume["job_id"], "kling-gen-res-1") is True

        state_path.write_text(
            json.dumps(
                {
                    "deleted_profile": "deleted_prof",
                    "query_sequence": [
                        {
                            "status": "succeeded",
                            "works": [{"urlWithoutWatermark": f"{base_url}/recovered.mp4"}],
                        }
                    ],
                }
            ),
            encoding="utf-8",
        )

        # 实例化全新 VideoTaskService 触发真实 __init__ recoverable() 恢复链路
        service_new, client_new, _ = _make_service_and_client(
            tmp_path, monkeypatch, allow_private=True, store=store
        )
        try:
            view_unknown = _wait_job_http(client_new, row_unknown["job_id"])
            assert view_unknown["status"] == "interrupted"
            assert view_unknown["result_unknown"] is True

            view_deleted = _wait_job_http(client_new, row_deleted["job_id"])
            assert view_deleted["status"] == "interrupted"
            assert view_deleted["error"]["code"] == "VIDEO_PROVIDER_CREDENTIALS_MISSING"
            assert store.get_by_id(row_deleted["job_id"])["upstream_task_id"] == "kling-gen-del-1"

            view_resume = _wait_job_http(client_new, row_resume["job_id"])
            assert view_resume["status"] == "succeeded", view_resume

            st = json.loads(state_path.read_text(encoding="utf-8"))
            assert not any(c and c[0] == "text_to_video" for c in st.get("invocations", []))
        finally:
            service_new.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_profile_switch_isolation_and_concurrent_no_double_submit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """AC5: 运行中切换 Provider 档案不串号；同 job 并发触发不双提交。"""
    media_dir = tmp_path / "media"
    media_dir.mkdir()
    mp4_path = media_dir / "iso.mp4"
    _prepare_mp4_fixture(mp4_path, monkeypatch)

    server, base_url = _start_file_server(media_dir)
    try:
        _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch, profile_id="team_cn")
        state_path.write_text(
            json.dumps(
                {
                    "query_sleep": 0.15,
                    "query_sequence": [
                        {"status": "processing"},
                        {
                            "status": "succeeded",
                            "works": [{"urlWithoutWatermark": f"{base_url}/iso.mp4"}],
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )
        service, client, _ = _make_service_and_client(
            tmp_path, monkeypatch, allow_private=True
        )
        try:
            resp = client.post(
                "/api/video-tasks",
                headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-iso"},
                json={
                    "prompt": "profile isolation check",
                    "provider_id": "kling-prod",
                    "model": "kling-v2-master",
                    "duration": 5,
                    "aspect_ratio": "16:9",
                    "production_context": dict(CONTEXT),
                },
            )
            assert resp.status_code == 202
            job_id = resp.json()["job_id"]

            # 任务运行期间经真实 HTTP 路由修改 Provider 绑定档案为 team_global
            cur_get = client.get("/api/providers", headers=ADMIN_HEADERS)
            assert cur_get.status_code == 200
            cur_rev = cur_get.json()["revision"]
            put_resp = client.put(
                f"/api/providers?expected_version={cur_rev}",
                headers=ADMIN_HEADERS,
                json=[
                    {
                        "id": "kling-prod",
                        "name": "可灵生产账号",
                        "protocol": "kling",
                        "base_url": "",
                        "video_protocol": "kling_cli",
                        "video_models": ["kling-v2-master"],
                        "cli_profile_id": "team_global",
                    }
                ],
            )
            assert put_resp.status_code == 200

            # 同时模拟热启动重复调度与底层 begin_remote_create 并发争抢，验证绝不双提交
            service.schedule(job_id)
            assert service.store.begin_remote_create(job_id) is False
            final = _wait_job_http(client, job_id)
            assert final["status"] == "succeeded", final

            st = json.loads(state_path.read_text(encoding="utf-8"))
            submit_traces = [
                t for t in st["traces"] if t["argv"] and t["argv"][0] == "text_to_video"
            ]
            query_traces = [
                t for t in st["traces"] if t["argv"] and t["argv"][0] == "query_tasks"
            ]
            assert len(submit_traces) == 1
            assert len(query_traces) >= 1
            # 全程轮询均锁定原快照档案 team_cn，绝不串号到 team_global
            assert all(t["profile_marker"] == "team_cn" for t in query_traces)
        finally:
            service.shutdown()
    finally:
        server.shutdown()


def test_kling_cli_cancel_via_http_kills_process_and_cleans_cancel_events(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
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

    _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
    state_path.write_text(json.dumps({"submit_sleep": 10.0}), encoding="utf-8")
    service, client, _ = _make_service_and_client(tmp_path, monkeypatch)
    try:
        resp = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-cancel-http"},
            json={
                "prompt": "cancel during submit",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp.status_code == 202
        job_id = resp.json()["job_id"]
        deadline = time.monotonic() + 5.0
        while time.monotonic() < deadline:
            with service._lock:
                if job_id in service._active_processes:
                    break
            time.sleep(0.05)
        t0 = time.monotonic()
        cancel_resp = client.post(
            f"/api/video-tasks/{job_id}/cancel", headers=EDITOR_HEADERS
        )
        assert cancel_resp.status_code == 200
        assert cancel_resp.json()["status"] == "canceled"
        assert time.monotonic() - t0 < 5.0

        # 等待后台收尾，确认 _cancel_events 不残留
        wait_clean = time.monotonic() + 5.0
        while time.monotonic() < wait_clean:
            with service._lock:
                if job_id not in service._cancel_events:
                    break
            time.sleep(0.05)
        with service._lock:
            assert job_id not in service._cancel_events
    finally:
        service.shutdown()
        service.shutdown()


def test_kling_cli_l2_lock_busy_blocks_submit_and_backs_off_poll(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    _, _, _ = _setup_kling_env(tmp_path, monkeypatch)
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


def test_kling_cli_error_sanitization_non_short_circuit_and_query_end_to_end(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    # 1. 非 insufficient/余额 短路路径下，Authorization: Bearer / Authorization=Bearer / 裸 token / api_key / secret 均须完整脱敏
    auth_bearer = cli_kling._sanitize_kling_error(
        "upstream rejected header Authorization: Bearer secret-tok-999 phone 13800138000"
    )
    assert "灵感值" not in auth_bearer
    assert "secret-tok-999" not in auth_bearer
    assert "13800138000" not in auth_bearer
    assert "[已脱敏]" in auth_bearer
    assert "[已脱敏手机号]" in auth_bearer

    auth_eq_jwt = cli_kling._sanitize_kling_error(
        "gateway error Authorization=Bearer eyJhbGciOiJIUzI1NiJ9.real_jwt_secret_999"
    )
    assert "灵感值" not in auth_eq_jwt
    assert "eyJhbGciOiJIUzI1NiJ9" not in auth_eq_jwt
    assert "real_jwt_secret_999" not in auth_eq_jwt
    assert "[已脱敏]" in auth_eq_jwt

    kv_secrets = cli_kling._sanitize_kling_error(
        "upstream bad request token=plain_tok_123456 api_key=sk_live_987654 secret=my_sec_000"
    )
    assert "灵感值" not in kv_secrets
    assert "plain_tok_123456" not in kv_secrets
    assert "sk_live_987654" not in kv_secrets
    assert "my_sec_000" not in kv_secrets
    assert "[已脱敏]" in kv_secrets

    # 2. 端到端 kling_query_task（stdout ok:false, status:400, exit 1）与 HTTP 任务落库回显均不得泄露 token 本体
    _, state_path, _ = _setup_kling_env(tmp_path, monkeypatch)
    secret_msg = (
        "upstream rejected header Authorization: Bearer real_upstream_jwt_abcdef123456 "  # noqa: S105  # 测试用例固定占位凭据或常量，非真实密钥
        "token=plain_tok_123456 13800138000"
    )
    state_path.write_text(
        json.dumps(
            {
                "submit_mode": "ok",
                "query_business_reject": True,
                "query_business_reject_message": secret_msg,
            }
        ),
        encoding="utf-8",
    )

    ctx_kling = cli_kling.resolve_kling_generation_context("team_cn")
    with pytest.raises(CleanroomException) as exc_q:
        cli_kling.kling_query_task(ctx_kling, "kling-gen-001")
    assert exc_q.value.status_code == 502
    assert exc_q.value.code == "VIDEO_PROVIDER_FAILED"
    assert "灵感值" not in exc_q.value.message
    assert "real_upstream_jwt_abcdef123456" not in exc_q.value.message
    assert "plain_tok_123456" not in exc_q.value.message
    assert "13800138000" not in exc_q.value.message
    assert "[已脱敏]" in exc_q.value.message

    service, client, _ = _make_service_and_client(tmp_path, monkeypatch)
    try:
        resp = client.post(
            "/api/video-tasks",
            headers={**EDITOR_HEADERS, "Idempotency-Key": "idem-kling-sanitize-e2e"},
            json={
                "prompt": "sanitization e2e check",
                "provider_id": "kling-prod",
                "model": "kling-v2-master",
                "duration": 5,
                "aspect_ratio": "16:9",
                "production_context": dict(CONTEXT),
            },
        )
        assert resp.status_code == 202
        final = _wait_job_http(client, resp.json()["job_id"], timeout=8.0)
        assert final["status"] == "failed"
        assert final["error"]["code"] == "VIDEO_PROVIDER_FAILED"
        err_msg = final["error"]["message"]
        assert "灵感值" not in err_msg
        assert "real_upstream_jwt_abcdef123456" not in err_msg
        assert "plain_tok_123456" not in err_msg
        assert "13800138000" not in err_msg
        assert "[已脱敏]" in err_msg
    finally:
        service.shutdown()
