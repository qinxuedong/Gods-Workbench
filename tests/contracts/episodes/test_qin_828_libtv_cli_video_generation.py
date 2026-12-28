"""QIN-828（Issue #1200）LibTV CLI 真实视频生成（libtv_cli 协议）契约与反证测试。

全部子进程均为隔离的本地 Python 假 CLI 夹具；零真实网络、零宿主 `~/.libtv` 副作用。
"""

from __future__ import annotations

import json
import os
import stat
import sys
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from gw.core import cli_adapters, cli_libtv, cli_profiles, cli_runtime, storage
from gw.core.auth import AuthContext
from gw.core.errors import CleanroomException
from gw.settings.service import ProviderService
from gw.video_tasks import service as video_service_module
from gw.video_tasks.service import VideoTaskService, download_provider_artifact
from gw.video_tasks.store import VideoTaskStore

PROJECT_ID = "prj-qin828-video"
CONTEXT = {
    "project_id": PROJECT_ID,
    "canvas_id": "cv-qin828",
    "entity_id": "ent-qin828",
}

_FAKE_LIBTV_VIDEO_SCRIPT = r"""
import json
import os
import sys
import time
from pathlib import Path

args = sys.argv[1:]
home = Path(os.environ.get("HOME") or os.environ.get("USERPROFILE") or ".")
cwd = Path(os.getcwd())
cfg_path = home / ".fake_libtv_video_cfg.json"
cfg = json.loads(cfg_path.read_text(encoding="utf-8")) if cfg_path.is_file() else {}
log_path = cfg.get("log_path")
if log_path:
    with open(log_path, "a", encoding="utf-8") as fh:
        fh.write(json.dumps({"args": args, "cwd": str(cwd), "home": str(home)}) + "\n")

if args == ["--version"]:
    print("1.2.2", flush=True)
    sys.exit(0)

if args == ["status"]:
    logged_in = cfg.get("logged_in", True)
    print(json.dumps({"cliVersion": "1.2.2", "auth": {"loggedIn": logged_in, "phone": "13800138000"}}), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "model" and args[1] != "search":
    model_key = args[1]
    if cfg.get("model_fail"):
        print("model not found", file=sys.stderr, flush=True)
        sys.exit(1)
    schemas = cfg.get("schemas") or {}
    schema = schemas.get(model_key) or {
        "key": model_key,
        "name": cfg.get("model_name", "Wan 2.6 T2V"),
        "tool_spec": {
            "parameters": {
                "properties": {
                    "duration": {"type": "integer", "enum": [5, 10]},
                    "ratio": {"type": "string", "enum": ["16:9", "9:16", "1:1"]},
                }
            }
        },
    }
    print(json.dumps(schema), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "project" and args[1] == "list":
    page = 1
    if "-p" in args:
        idx = args.index("-p")
        if idx + 1 < len(args):
            page = int(args[idx + 1])
    state_file = Path(cfg["server_state_path"])
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.is_file() else {"projects": []}
    if cfg.get("paginate_two_pages"):
        if page == 1:
            items = [{"projectUuid": f"other-{i}", "name": f"other-{i}"} for i in range(50)]
            print(json.dumps({"list": items, "totalPages": 2}), flush=True)
            sys.exit(0)
        items = list(state.get("projects", []))
        print(json.dumps({"list": items, "totalPages": 2}), flush=True)
        sys.exit(0)
    print(json.dumps({"list": state.get("projects", []), "totalPages": 1}), flush=True)
    sys.exit(0)

if len(args) >= 3 and args[0] == "project" and args[1] == "create":
    name = args[2]
    state_file = Path(cfg["server_state_path"])
    state = json.loads(state_file.read_text(encoding="utf-8")) if state_file.is_file() else {"projects": []}
    new_uuid = cfg.get("created_uuid", f"uuid-created-{len(state['projects']) + 1}")
    state["projects"].append({"projectUuid": new_uuid, "name": name})
    state_file.write_text(json.dumps(state), encoding="utf-8")
    if cfg.get("create_drop_stdout"):
        sys.exit(1)
    print(json.dumps({"projectUuid": new_uuid, "name": name}), flush=True)
    sys.exit(0)

if len(args) >= 3 and args[0] == "project" and args[1] == "use":
    uuid_val = args[2]
    libtv_dir = cwd / ".libtv"
    libtv_dir.mkdir(parents=True, exist_ok=True)
    written_uuid = cfg.get("use_wrong_uuid", uuid_val)
    (libtv_dir / "project.json").write_text(
        json.dumps({"projectUuid": written_uuid}), encoding="utf-8"
    )
    print(json.dumps({"ok": True, "projectUuid": written_uuid}), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "node" and args[1] == "create":
    if cfg.get("stderr_flood"):
        # Write > 100 KiB to stderr; stdout JSON must remain intact
        sys.stderr.write("STDERR_NOISE_" * 10000 + "\n")
        sys.stderr.flush()
    if cfg.get("node_sleep"):
        marker = cfg.get("node_started_marker")
        if marker:
            Path(marker).write_text("started", encoding="utf-8")
        time.sleep(float(cfg["node_sleep"]))
    if cfg.get("node_exit_code"):
        print(json.dumps({"ok": False, "failedReason": cfg.get("node_error", "quota exceeded")}), flush=True)
        sys.exit(int(cfg["node_exit_code"]))
    urls = cfg.get("result_urls", ["https://cdn.example.invalid/video.mp4"])
    print(json.dumps({"ok": True, "status": "completed", "nodeKey": args[2], "url": urls}), flush=True)
    sys.exit(0)

print(json.dumps({"ok": False, "error": f"unknown args: {args}"}), file=sys.stderr, flush=True)
sys.exit(2)
"""


def _auth(name: str = "alice", role: str = "editor") -> AuthContext:
    return AuthContext(
        role=role,
        subject=f"local:{name}",
        mode="local",
        identity_domain="local_dev",
    )


def _install_fake_cli(tmp_path: Path, monkeypatch) -> Path:
    script = tmp_path / "fake_libtv.py"
    script.write_text(_FAKE_LIBTV_VIDEO_SCRIPT, encoding="utf-8")
    if os.name == "nt":
        wrapper = tmp_path / "libtv.cmd"
        wrapper.write_text(f'@echo off\r\n"{sys.executable}" "{script}" %*\r\n', encoding="utf-8")
    else:
        wrapper = tmp_path / "libtv"
        wrapper.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{script}" "$@"\n', encoding="utf-8")
        wrapper.chmod(wrapper.stat().st_mode | stat.S_IXUSR)
    monkeypatch.setattr(cli_libtv, "resolve_executable", lambda: str(wrapper))
    return wrapper


def _ensure_profile(profile_id: str) -> str:
    if profile_id == "default":
        return "default"
    meta = cli_profiles.read_metadata(cli_libtv.PROVIDER)
    if profile_id in meta.get("profiles", {}):
        return profile_id
    created = cli_libtv.create_profile_payload(f"测试-{profile_id}", int(meta.get("version", 0)))
    return created["profile"]["profile_id"]


def _write_profile_cfg(profile_id: str, cfg: dict[str, Any]) -> Path:
    home = Path(cli_libtv.build_libtv_env(profile_id)["HOME"])
    home.mkdir(parents=True, exist_ok=True)
    cfg_path = home / ".fake_libtv_video_cfg.json"
    cfg_path.write_text(json.dumps(cfg), encoding="utf-8")
    return cfg_path


@pytest.fixture(autouse=True)
def _reset_libtv_controller_state():
    """防止同进程前序 TestClient lifespan 关闭后遗留 _shutdown_event。"""
    cli_libtv.prepare_startup()
    yield
    cli_libtv.prepare_startup()


def _setup_service(tmp_path: Path, monkeypatch, *, allow_private: bool = False):
    context = _auth()
    store = VideoTaskStore(tmp_path / "video_store")
    svc = VideoTaskService(store, allow_private_artifacts_for_test=allow_private)
    svc._validate_context = lambda *_args: None
    owner = svc.actor(context)
    monkeypatch.setattr(
        video_service_module.default_projects_service,
        "_get_source_owner_key",
        lambda *_args: owner,
    )
    store.register_project_owner(PROJECT_ID, owner, owner)
    return svc, context


def _register_libtv_provider(profile_id: str = "studio_a", model: str = "wan2.6-t2v") -> None:
    ProviderService().replace(
        [
            {
                "id": "libtv-main",
                "name": "LibTV 主账户",
                "base_url": "",
                "protocol": "libtv",
                "video_protocol": "libtv_cli",
                "cli_profile_id": profile_id,
                "video_models": [model],
            }
        ],
        1,
    )


def _enable_cli_execution(monkeypatch, enabled: bool = True) -> None:
    monkeypatch.setattr(cli_runtime, "cli_execution_enabled", lambda: enabled)
    monkeypatch.setattr(cli_adapters, "read_config", lambda: {"enabled": enabled})


def _wait_terminal(svc: VideoTaskService, job_id: str, context: AuthContext, timeout: float = 15.0) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        view = svc.get_job(job_id, context)
        if view["status"] in {"succeeded", "failed", "canceled", "interrupted"}:
            return view
        time.sleep(0.05)
    raise AssertionError(f"Job {job_id} did not finish within {timeout}s")


def _payload(**overrides: Any) -> dict[str, Any]:
    base = {
        "prompt": "赛博雨夜镜头",
        "provider_id": "libtv-main",
        "model": "wan2.6-t2v",
        "duration": 5,
        "aspect_ratio": "16:9",
        "production_context": dict(CONTEXT),
    }
    base.update(overrides)
    return base


def test_end_to_end_libtv_cli_generation_prompt_injection_stderr_flood_and_q1_reuse(
    tmp_path, monkeypatch
):
    """AC1-AC4 + 注入防护 + stderr 超限隔离 + Q1 二次复用无重复建画布。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_a")
    _register_libtv_provider(pid, "wan2.6-t2v")
    log_path = tmp_path / "cli.log"
    state_path = tmp_path / "server_state.json"
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "created_uuid": "uuid-canvas-001",
            "stderr_flood": True,
            "result_urls": ["https://cdn.example.invalid/out.mp4"],
        },
    )
    svc, ctx = _setup_service(tmp_path, monkeypatch)
    downloaded_urls: list[str] = []

    def fake_download(url: str, dest: Path, *, allow_private_for_test: bool = False, cancel_check=None) -> int:
        assert allow_private_for_test is False
        downloaded_urls.append(url)
        dest.write_bytes(b"fake-mp4-bytes")
        return 14

    monkeypatch.setattr(video_service_module, "download_provider_artifact", fake_download)
    monkeypatch.setattr(
        svc,
        "_probe",
        lambda _p: {"width": 1280, "height": 720, "duration_seconds": 5.0, "video_codec": "h264"},
    )

    # 1. 提交含危险前缀的 prompt（--run --help），验证 --prompt= 防注入
    created = svc.create_generation(_payload(prompt="--run --help"), "idem-qin828-1", ctx)
    assert "_cli_video_protocol" not in created
    assert "_cli_profile_id" not in created
    done = _wait_terminal(svc, created["job_id"], ctx)
    assert done["status"] == "succeeded", done
    assert downloaded_urls == ["https://cdn.example.invalid/out.mp4"]

    # 检查 CLI 调用日志：包含 project list / project create / project use / node create --prompt=--run --help
    entries = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    node_cmds = [e["args"] for e in entries if e["args"][:2] == ["node", "create"]]
    assert len(node_cmds) == 1
    assert "--prompt=--run --help" in node_cmds[0]
    assert "-s" in node_cmds[0]
    assert "model=Wan 2.6 T2V" in node_cmds[0]
    assert "duration=5" in node_cmds[0]
    assert "ratio=16:9" in node_cmds[0]
    assert "-p" in node_cmds[0] and "uuid-canvas-001" in node_cmds[0]
    assert node_cmds[0][-1] == "--run"

    # 2. 二次生成同一项目：命中 Q1 快速路径，零 project list/create/use 调用
    log_path.write_text("", encoding="utf-8")
    created2 = svc.create_generation(_payload(prompt="第二镜"), "idem-qin828-2", ctx)
    done2 = _wait_terminal(svc, created2["job_id"], ctx)
    assert done2["status"] == "succeeded", done2
    entries2 = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    project_cmds2 = [e["args"] for e in entries2 if e["args"] and e["args"][0] == "project"]
    assert project_cmds2 == []


def test_preflight_gates_reject_before_job_creation(tmp_path, monkeypatch):
    """未开执行开关 / 未登录 / 模型不支持时长或宽高比时在 create_generation 同步拦截。"""
    _install_fake_cli(tmp_path, monkeypatch)
    pid = _ensure_profile("studio_a")
    _register_libtv_provider(pid, "wan2.6-t2v")
    svc, ctx = _setup_service(tmp_path, monkeypatch)

    # 1. CLI 执行开关关闭
    _enable_cli_execution(monkeypatch, False)
    with pytest.raises(CleanroomException) as exc1:
        svc.create_generation(_payload(), "idem-gate-1", ctx)
    assert exc1.value.code == "VIDEO_PROVIDER_CREDENTIALS_MISSING"

    # 2. 开关开启但账户未登录
    _enable_cli_execution(monkeypatch, True)
    _write_profile_cfg(pid, {"logged_in": False})
    with pytest.raises(CleanroomException) as exc2:
        svc.create_generation(_payload(), "idem-gate-2", ctx)
    assert exc2.value.code == "VIDEO_PROVIDER_CREDENTIALS_MISSING"

    # 3. 已登录但 duration 不在 schema enum [5, 10] 中
    _write_profile_cfg(pid, {"logged_in": True})
    with pytest.raises(CleanroomException) as exc3:
        svc.create_generation(_payload(duration=7), "idem-gate-3", ctx)
    assert exc3.value.code == "VIDEO_MODEL_UNSUPPORTED"
    assert exc3.value.status_code == 422


def test_canvas_quadrants_pagination_and_create_lost_stdout_no_duplicate(tmp_path, monkeypatch):
    """Q2/Q3/Q4 隔离、Q5 分页查重与 project create 丢失响应单次复查（绝不二次 create）。"""
    _install_fake_cli(tmp_path, monkeypatch)
    profile_id = _ensure_profile("studio_q")
    state_path = tmp_path / "srv_q.json"
    log_path = tmp_path / "cli_q.log"
    cname = cli_libtv.canvas_name_for_project("prj-q")

    # Q5 分页查重：第 2 页命中已有同名画布 → 复用且不调 project create
    state_path.write_text(json.dumps({"projects": [{"projectUuid": "uuid-p2", "name": cname}]}), encoding="utf-8")
    _write_profile_cfg(
        profile_id,
        {"log_path": str(log_path), "server_state_path": str(state_path), "paginate_two_pages": True},
    )
    resolved = cli_libtv.ensure_project_canvas(profile_id, "prj-q")
    assert resolved == "uuid-p2"
    cmds = [json.loads(line)["args"] for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert not any(c[:2] == ["project", "create"] for c in cmds)

    # Q2 冲突：canvas_map 与 .libtv/project.json 不一致 → fail-closed
    cwd = cli_libtv.build_libtv_cwd(profile_id, project_id="prj-q")
    (cwd / ".libtv" / "project.json").write_text(json.dumps({"projectUuid": "uuid-conflict"}), encoding="utf-8")
    with pytest.raises(CleanroomException) as q2_exc:
        cli_libtv.ensure_project_canvas(profile_id, "prj-q")
    assert q2_exc.value.code == "VIDEO_PROVIDER_FAILED"

    # Q3 恢复：删除本地 .libtv/project.json 后自动查验远端并重绑
    (cwd / ".libtv" / "project.json").unlink()
    assert cli_libtv.ensure_project_canvas(profile_id, "prj-q") == "uuid-p2"

    # Q4 未受管本地绑定：无 canvas_map 记录但有本地 .libtv/project.json → fail-closed
    cwd4 = cli_libtv.build_libtv_cwd(profile_id, project_id="prj-q4")
    (cwd4 / ".libtv").mkdir(parents=True, exist_ok=True)
    (cwd4 / ".libtv" / "project.json").write_text(json.dumps({"projectUuid": "uuid-rogue"}), encoding="utf-8")
    with pytest.raises(CleanroomException) as q4_exc:
        cli_libtv.ensure_project_canvas(profile_id, "prj-q4")
    assert q4_exc.value.code == "VIDEO_PROVIDER_FAILED"

    # Q5 project create 响应丢失：仅单次复查命中复用，绝不二次 create
    state_path2 = tmp_path / "srv_q5.json"
    log_path2 = tmp_path / "cli_q5.log"
    state_path2.write_text(json.dumps({"projects": []}), encoding="utf-8")
    _write_profile_cfg(
        profile_id,
        {
            "log_path": str(log_path2),
            "server_state_path": str(state_path2),
            "create_drop_stdout": True,
            "created_uuid": "uuid-lost-stdout",
        },
    )
    assert cli_libtv.ensure_project_canvas(profile_id, "prj-q5") == "uuid-lost-stdout"
    cmds5 = [json.loads(line)["args"] for line in log_path2.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert sum(1 for c in cmds5 if c[:2] == ["project", "create"]) == 1


def test_l3_active_video_job_blocks_profile_delete_atomically(tmp_path, monkeypatch):
    """L3 TOCTOU 防护：活动视频任务注册后 delete_profile_payload 必返 409 且不写 deleting tombstone。"""
    _install_fake_cli(tmp_path, monkeypatch)
    created = cli_libtv.create_profile_payload("测试工作号", 0)
    pid = created["profile"]["profile_id"]
    ver = created["version"]

    cli_libtv.register_active_video_job("job-active-1", pid)
    try:
        with pytest.raises(CleanroomException) as exc:
            cli_libtv.delete_profile_payload(pid, ver)
        assert exc.value.status_code == 409
        assert exc.value.code == "CLI_PROFILE_BUSY"
        # 确认未写入 deleting 状态
        meta = cli_profiles.read_metadata(cli_libtv.PROVIDER)
        entries_by_id = {p["profile_id"]: p for p in meta["profiles"]}
        assert entries_by_id[pid]["status"] == "active"
    finally:
        cli_libtv.unregister_active_video_job("job-active-1")

    # 注销后允许删除
    deleted = cli_libtv.delete_profile_payload(pid, ver)
    assert pid not in {p["profile_id"] for p in deleted["profiles"]}


def test_cancel_terminates_running_libtv_subprocess_and_never_publishes(tmp_path, monkeypatch):
    """取消运行中任务立即终止 libtv 子进程，状态保持 canceled 且不发布产物。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_c")
    _register_libtv_provider(pid, "wan2.6-t2v")
    started_marker = tmp_path / "node_started.flag"
    state_path = tmp_path / "srv_c.json"
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "server_state_path": str(state_path),
            "node_sleep": 30,
            "node_started_marker": str(started_marker),
        },
    )
    svc, ctx = _setup_service(tmp_path, monkeypatch)
    created = svc.create_generation(_payload(), "idem-cancel-1", ctx)

    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline and not started_marker.exists():
        time.sleep(0.05)
    assert started_marker.exists(), "假 libtv node create 应已启动"

    canceled = svc.cancel(created["job_id"], ctx)
    assert canceled["status"] == "canceled"
    # 等待 worker 清理完成
    end_deadline = time.monotonic() + 5.0
    while time.monotonic() < end_deadline and svc.active_job_count() > 0:
        time.sleep(0.05)
    assert svc.active_job_count() == 0
    final = svc.get_job(created["job_id"], ctx)
    assert final["status"] == "canceled"
    assert final.get("artifact") is None


def test_set_upstream_task_failure_and_restart_recovery_never_resubmit(tmp_path, monkeypatch):
    """set_upstream_task 返回 False/抛错绝不调 --run；重启恢复带 upstream_task_id 直接 mark_interrupted(unknown=True)。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_r")
    _register_libtv_provider(pid, "wan2.6-t2v")
    log_path = tmp_path / "cli_r.log"
    state_path = tmp_path / "srv_r.json"
    _write_profile_cfg(
        pid,
        {"logged_in": True, "log_path": str(log_path), "server_state_path": str(state_path)},
    )
    svc, ctx = _setup_service(tmp_path, monkeypatch)

    # 1. set_upstream_task 抛异常 → mark_interrupted(unknown=True) 且绝不执行 node create --run
    def boom(*_args, **_kwargs):
        raise RuntimeError("sqlite busy")

    monkeypatch.setattr(svc.store, "set_upstream_task", boom)
    created = svc.create_generation(_payload(), "idem-up-boom", ctx)
    done = _wait_terminal(svc, created["job_id"], ctx)
    assert done["status"] == "interrupted"
    assert done["result_unknown"] is True
    cmds = [json.loads(line)["args"] for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert not any(c[:2] == ["node", "create"] for c in cmds)

    # 2. 重启恢复：即使 Provider 已被删除，已有 upstream_task_id 的 libtv_cli 任务直接转 interrupted(unknown=True)
    row = svc.store.get_by_id(created["job_id"])
    assert row is not None
    # 构造一条处于 running 且带 upstream_task_id 的重启行直接交给 _run_generation
    restarted_row = dict(row)
    restarted_row["status"] = "running"
    restarted_row["upstream_task_id"] = "uuid-old:gw_1234567890ab"
    restarted_row["upstream_create_dispatched"] = 1
    marked: list[tuple[str, str, bool]] = []
    monkeypatch.setattr(
        svc.store,
        "mark_interrupted",
        lambda jid, code, _msg, unknown=False: marked.append((jid, code, unknown)),
    )
    svc._run_generation(restarted_row, json.loads(row["request_json"]))
    assert marked == [(created["job_id"], "VIDEO_CREATE_RESULT_UNKNOWN", True)]


def test_ssrf_first_valid_https_url_fails_closed_without_fallback(tmp_path, monkeypatch):
    """SSRF 反证：url[] 首条合法 https:// 为内网地址时必须 fail-closed，绝不跳到第二条 URL。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_s")
    _register_libtv_provider(pid, "wan2.6-t2v")
    state_path = tmp_path / "srv_s.json"
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "server_state_path": str(state_path),
            "result_urls": [
                "https://127.0.0.1/private-ssrf.mp4",
                "https://cdn.example.invalid/second-should-never-be-tried.mp4",
            ],
        },
    )
    # 生产默认 allow_private_artifacts_for_test=False
    svc, ctx = _setup_service(tmp_path, monkeypatch, allow_private=False)
    created = svc.create_generation(_payload(), "idem-ssrf-1", ctx)
    done = _wait_terminal(svc, created["job_id"], ctx)
    assert done["status"] == "failed"
    assert done["error"]["code"] == "VIDEO_DOWNLOAD_BLOCKED"


def test_download_provider_artifact_cancel_check_aborts_cleanly(tmp_path):
    """download_provider_artifact 收到 cancel_check=True 时立即中止并清理部分文件。"""
    dest = tmp_path / "part.mp4"
    with pytest.raises(CleanroomException) as exc:
        download_provider_artifact(
            "https://cdn.example.invalid/video.mp4",
            dest,
            allow_private_for_test=False,
            cancel_check=lambda: True,
        )
    assert exc.value.code == "VIDEO_TASK_CANCELLED"
    assert not dest.exists()


def test_agent_runtime_global_scoped_tools_recognizes_libtv_cli_readiness(tmp_path, monkeypatch):
    """Agent runtime 视频工具就绪优先级支持 libtv_cli（执行开关 + 登录态）。"""
    from gw.agent_runtime.adapters import global_scoped_tools

    _install_fake_cli(tmp_path, monkeypatch)
    pid_off = _ensure_profile("studio_off")
    pid_on = _ensure_profile("studio_on")
    ProviderService().replace(
        [
            {
                "id": "libtv-off",
                "name": "LibTV 未登录",
                "base_url": "",
                "protocol": "libtv",
                "video_protocol": "libtv_cli",
                "cli_profile_id": pid_off,
                "video_models": ["wan2.6-t2v"],
            },
            {
                "id": "libtv-on",
                "name": "LibTV 已登录",
                "base_url": "",
                "protocol": "libtv",
                "video_protocol": "libtv_cli",
                "cli_profile_id": pid_on,
                "video_models": ["wan2.6-t2v"],
            },
        ],
        1,
    )
    _write_profile_cfg(pid_off, {"logged_in": False})
    _write_profile_cfg(pid_on, {"logged_in": True})
    _enable_cli_execution(monkeypatch, True)

    # 已登录的 libtv-on 优先于排在前面的未登录 libtv-off
    assert global_scoped_tools._resolve_default_video_provider_and_model() == (
        "libtv-on",
        "wan2.6-t2v",
    )

    # 关闭 CLI 执行开关后，step 2 跳过两者，回退首个候选 libtv-off
    _enable_cli_execution(monkeypatch, False)
    assert global_scoped_tools._resolve_default_video_provider_and_model() == (
        "libtv-off",
        "wan2.6-t2v",
    )
