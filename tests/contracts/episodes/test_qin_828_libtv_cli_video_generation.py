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
        fh.write(
            json.dumps(
                {
                    "args": args,
                    "cwd": str(cwd),
                    "home": os.environ.get("HOME", ""),
                    "userprofile": os.environ.get("USERPROFILE", ""),
                    "env_has_libtv_token": "LIBTV_TOKEN" in os.environ,
                }
            )
            + "\n"
        )

if args == ["--version"]:
    print("1.2.2", flush=True)
    sys.exit(0)

if args == ["status"]:
    if cfg.get("status_sleep"):
        time.sleep(float(cfg["status_sleep"]))
    logged_in = cfg.get("logged_in", True)
    print(json.dumps({"cliVersion": "1.2.2", "auth": {"loggedIn": logged_in, "phone": "13800138000"}}), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "model" and args[1] in {"search", "list"}:
    items = cfg.get("model_catalog") or [
        {"key": "wan2.6-t2v", "name": "Wan 2.6 T2V", "type": "video"},
        {"key": "kling-v2", "name": "Kling V2", "type": "video"},
    ]
    print(json.dumps({"list": items}), flush=True)
    sys.exit(0)

if len(args) >= 2 and args[0] == "model" and args[1] != "search":
    if cfg.get("model_sleep"):
        time.sleep(float(cfg["model_sleep"]))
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
    if cfg.get("project_create_sleep"):
        time.sleep(float(cfg["project_create_sleep"]))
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
    if cfg.get("node_stderr_secret"):
        sys.stderr.write(str(cfg["node_stderr_secret"]) + "\n")
        sys.stderr.flush()
    if cfg.get("node_exit_code"):
        print(json.dumps({"ok": False, "failedReason": cfg.get("node_error", "quota exceeded")}), flush=True)
        sys.exit(int(cfg["node_exit_code"]))
    if cfg.get("node_invalid_json"):
        print("NOT_VALID_JSON{{{", flush=True)
        sys.exit(0)
    if cfg.get("node_missing_url"):
        print(json.dumps({"ok": True, "status": "completed", "nodeKey": args[2]}), flush=True)
        sys.exit(0)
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
    expected_home = Path(cli_libtv.build_libtv_env(pid)["HOME"]).resolve()
    expected_cwd = cli_libtv.build_libtv_cwd(pid, project_id=PROJECT_ID).resolve()
    for entry in entries:
        assert entry["env_has_libtv_token"] is False, "子进程 env 绝不能透传 LIBTV_TOKEN"
        assert Path(entry["home"]).resolve() == expected_home
        if entry["userprofile"]:
            assert Path(entry["userprofile"]).resolve() == expected_home
    node_entries = [e for e in entries if e["args"][:2] == ["node", "create"]]
    assert len(node_entries) == 1
    assert Path(node_entries[0]["cwd"]).resolve() == expected_cwd
    node_cmds = [e["args"] for e in node_entries]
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

    # 2. 真实 SQLite 重启恢复（绝不 mock mark_interrupted）：
    # 在同一 SQLite 库中插入一条 running + upstream_task_id + upstream_create_dispatched=1 的记录，
    # 删除 Provider 后实例化全新 VideoTaskStore + VideoTaskService，验证 recoverable() 真实冷读落库 interrupted(unknown=True)
    store_root = tmp_path / "restart_real_store"
    store1 = VideoTaskStore(store_root)
    owner = svc.actor(ctx)
    store1.register_project_owner(PROJECT_ID, owner, owner)
    req_snapshot = dict(_payload())
    req_snapshot["_cli_video_protocol"] = "libtv_cli"
    req_snapshot["_cli_profile_id"] = pid
    req_snapshot["_cli_platform"] = "libtv"
    req_snapshot["_cli_model_name"] = "Wan 2.6 T2V"
    req_snapshot["_cli_param_args"] = ["-s", "duration=5", "-s", "ratio=16:9"]
    row1, _ = store1.create_job(
        actor=owner,
        operation="video-generation",
        key="idem-real-restart-1",
        request=req_snapshot,
        project_id=PROJECT_ID,
        canvas_id=CONTEXT["canvas_id"],
        entity_id=CONTEXT["entity_id"],
        provider_id="libtv-main",
        model="wan2.6-t2v",
    )
    assert store1.mark_running(row1["job_id"]) is not None
    assert store1.begin_remote_create(row1["job_id"]) is True
    assert store1.set_upstream_task(row1["job_id"], "uuid-old:gw_1234567890ab") is True
    # 删除 Provider 模拟重启后配置已变
    ProviderService().replace([], ProviderService().get_snapshot().revision)
    log_path.write_text("", encoding="utf-8")

    # 冷启全新 Store + Service（__init__ 自动扫描 recoverable() 并执行恢复）
    store2 = VideoTaskStore(store_root)
    svc2 = VideoTaskService(store2)
    try:
        recovered = _wait_terminal(svc2, row1["job_id"], ctx)
        assert recovered["status"] == "interrupted", recovered
        assert recovered["result_unknown"] is True
        assert recovered["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
        # 直接冷读 SQLite 核实 upstream_task_id 保留且 result_unknown=1
        raw_db = store2.get_by_id(row1["job_id"])
        assert raw_db is not None
        assert raw_db["status"] == "interrupted"
        assert raw_db["upstream_task_id"] == "uuid-old:gw_1234567890ab"
        assert int(raw_db["result_unknown"]) == 1
        # 绝未二次调用 node create
        cmds_after = [
            json.loads(line)["args"]
            for line in log_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        assert not any(c[:2] == ["node", "create"] for c in cmds_after)
    finally:
        svc2.executor.shutdown(wait=True)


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


def test_b1_service_shutdown_marks_dispatched_libtv_job_interrupted_and_persists_across_lifespan(
    tmp_path, monkeypatch
):
    """B1 回归：服务关闭 cli_libtv.shutdown() 必须把已派发 --run 任务落库 interrupted(unknown=True)，绝不滞留 running。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_shutdown")
    _register_libtv_provider(pid, "wan2.6-t2v")
    started_marker = tmp_path / "shutdown_node_started.flag"
    state_path = tmp_path / "srv_shutdown.json"
    log_path = tmp_path / "cli_shutdown.log"
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "node_sleep": 30,
            "node_started_marker": str(started_marker),
        },
    )
    store_root = tmp_path / "shutdown_store"
    ctx = _auth()
    store1 = VideoTaskStore(store_root)
    svc1 = VideoTaskService(store1)
    svc1._validate_context = lambda *_args: None
    owner = svc1.actor(ctx)
    monkeypatch.setattr(
        video_service_module.default_projects_service,
        "_get_source_owner_key",
        lambda *_args: owner,
    )
    store1.register_project_owner(PROJECT_ID, owner, owner)

    created = svc1.create_generation(_payload(), "idem-b1-shutdown", ctx)
    deadline = time.monotonic() + 10.0
    while time.monotonic() < deadline and not started_marker.exists():
        time.sleep(0.05)
    assert started_marker.exists(), "假 libtv node create 应已启动"

    # 触发服务关闭
    cli_libtv.shutdown()
    svc1.executor.shutdown(wait=True)

    # 核实 SQLite 真实落库 interrupted(unknown=True) 且保留 upstream_task_id
    raw1 = store1.get_by_id(created["job_id"])
    assert raw1 is not None
    assert raw1["status"] == "interrupted", raw1
    assert raw1["error_code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
    assert int(raw1["result_unknown"]) == 1
    assert raw1["upstream_task_id"] and ":" in raw1["upstream_task_id"]

    # 模拟第二次 lifespan 启动冷读，确认 GET 仍为 interrupted 且不二次派发 node create
    cli_libtv.prepare_startup()
    store2 = VideoTaskStore(store_root)
    svc2 = VideoTaskService(store2)
    try:
        view2 = svc2.get_job(created["job_id"], ctx)
        assert view2["status"] == "interrupted", view2
        assert view2["result_unknown"] is True
        cmds = [
            json.loads(line)["args"]
            for line in log_path.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
        assert sum(1 for c in cmds if c[:2] == ["node", "create"]) == 1
    finally:
        svc2.executor.shutdown(wait=True)


def test_subprocess_failures_timeout_invalid_json_missing_url_and_redaction(tmp_path, monkeypatch):
    """B4：非零退出码+脱敏、MAX_REMOTE_WAIT 超时转 interrupted、非法 JSON、缺 url 全部 fail-closed。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_err")
    _register_libtv_provider(pid, "wan2.6-t2v")
    state_path = tmp_path / "srv_err.json"
    log_path = tmp_path / "cli_err.log"
    svc, ctx = _setup_service(tmp_path, monkeypatch)

    # 1. 非零退出码 + 敏感信息脱敏（token / 手机号 / 本机路径绝不透传）
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "node_exit_code": 1,
            "node_error": "Bearer sk-secret-token-999999 phone 13800138000 at C:\\Users\\alice\\secret.json and /home/alice/key.pem",
        },
    )
    job_fail = svc.create_generation(_payload(), "idem-err-exit", ctx)
    done_fail = _wait_terminal(svc, job_fail["job_id"], ctx)
    assert done_fail["status"] == "failed", done_fail
    assert done_fail["error"]["code"] == "VIDEO_PROVIDER_FAILED"
    err_msg = done_fail["error"]["message"]
    assert "sk-secret-token-999999" not in err_msg
    assert "13800138000" not in err_msg
    assert "C:\\Users\\alice" not in err_msg
    assert "/home/alice" not in err_msg
    assert "[REDACTED]" in err_msg and "<path>" in err_msg

    # 2. 退出码 0 但 stdout 为非法 JSON → interrupted(unknown=True)（不误判 failed 且不自动重提）
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "node_invalid_json": True,
        },
    )
    job_badjson = svc.create_generation(_payload(), "idem-err-badjson", ctx)
    done_badjson = _wait_terminal(svc, job_badjson["job_id"], ctx)
    assert done_badjson["status"] == "interrupted", done_badjson
    assert done_badjson["result_unknown"] is True
    assert done_badjson["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"

    # 3. 缺 url 字段 → failed
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "node_missing_url": True,
        },
    )
    job_nourl = svc.create_generation(_payload(), "idem-err-nourl", ctx)
    done_nourl = _wait_terminal(svc, job_nourl["job_id"], ctx)
    assert done_nourl["status"] == "failed", done_nourl
    assert done_nourl["error"]["code"] == "VIDEO_PROVIDER_RESPONSE_INVALID"

    # 4. MAX_REMOTE_WAIT 超时 → interrupted(unknown=True) + upstream_task_id 保留 + node create 仅 1 次
    log_path.write_text("", encoding="utf-8")
    monkeypatch.setattr(video_service_module, "MAX_REMOTE_WAIT", 1.0)
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "node_sleep": 15,
        },
    )
    job_to = svc.create_generation(_payload(), "idem-err-timeout", ctx)
    done_to = _wait_terminal(svc, job_to["job_id"], ctx, timeout=10.0)
    assert done_to["status"] == "interrupted", done_to
    assert done_to["result_unknown"] is True
    assert done_to["error"]["code"] == "VIDEO_CREATE_RESULT_UNKNOWN"
    raw_to = svc.store.get_by_id(job_to["job_id"])
    assert raw_to is not None and raw_to["upstream_task_id"]
    cmds_to = [
        json.loads(line)["args"]
        for line in log_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert sum(1 for c in cmds_to if c[:2] == ["node", "create"]) == 1


def test_concurrent_canvas_create_stale_lock_recovery_and_cold_read(tmp_path, monkeypatch):
    """B3/B4：并发 ensure_project_canvas 只创建一次、僵死锁接管、活锁不接管、canvas_map.json 冷读与绑定失败回滚。"""
    _install_fake_cli(tmp_path, monkeypatch)
    pid = _ensure_profile("studio_lock")
    state_path = tmp_path / "srv_lock.json"
    log_path = tmp_path / "cli_lock.log"
    state_path.write_text(json.dumps({"projects": []}), encoding="utf-8")
    _write_profile_cfg(
        pid,
        {
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "project_create_sleep": 0.25,
            "created_uuid": "uuid-race-single",
        },
    )

    # 1. 双线程并发竞态 ensure_project_canvas → 返回相同 UUID 且 project create 严格 1 次
    results: list[str] = []
    errors: list[Exception] = []

    def worker():
        try:
            results.append(cli_libtv.ensure_project_canvas(pid, "prj-race"))
        except Exception as exc:
            errors.append(exc)

    t1 = threading.Thread(target=worker)
    t2 = threading.Thread(target=worker)
    t1.start()
    t2.start()
    t1.join(timeout=15.0)
    t2.join(timeout=15.0)
    assert errors == [], errors
    assert results == ["uuid-race-single", "uuid-race-single"]
    cmds = [
        json.loads(line)["args"]
        for line in log_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert sum(1 for c in cmds if c[:2] == ["project", "create"]) == 1

    # 2. canvas_map.json 磁盘冷读核验
    map_path = cli_profiles.canvas_map_path(cli_libtv.PROVIDER, pid)
    disk_map = json.loads(map_path.read_text(encoding="utf-8"))
    assert disk_map["projects"]["prj-race"]["project_uuid"] == "uuid-race-single"

    # 3. 僵死锁文件（死 PID + 过期时间戳）被安全接管
    lock_path, gate_path = cli_profiles.canvas_lock_paths(cli_libtv.PROVIDER, pid, "prj-stale")
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    lock_path.write_text(
        json.dumps(
            {
                "pid": 999999,
                "owner_token": "dead-owner",
                "op": "canvas_bind",
                "created_at": 1.0,
                "heartbeat_at": 1.0,
                "hard_timeout_sec": 120,
            }
        ),
        encoding="utf-8",
    )
    resolved_stale = cli_libtv.ensure_project_canvas(pid, "prj-stale")
    assert resolved_stale == "uuid-race-single"

    # 4. 活锁（当前进程 PID + 新鲜心跳）绝不被误接管
    live_lock, live_gate = cli_profiles.canvas_lock_paths(cli_libtv.PROVIDER, pid, "prj-live")
    held = cli_profiles.acquire_lock(live_lock, live_gate, op="canvas_bind", hard_timeout_sec=60)
    try:
        with pytest.raises(CleanroomException) as live_exc:
            cli_profiles.acquire_lock(
                live_lock,
                live_gate,
                op="canvas_bind",
                hard_timeout_sec=60,
            )
        assert live_exc.value.status_code == 409
        assert live_exc.value.code == "CLI_LOCK_HOLDER_ALIVE"
    finally:
        held.release()

    # 5. project use 写入错误 UUID（绑定验证失败）→ 回滚且不写 canvas_map
    _write_profile_cfg(
        pid,
        {
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "use_wrong_uuid": "uuid-tampered",
        },
    )
    with pytest.raises(CleanroomException) as bind_exc:
        cli_libtv.ensure_project_canvas(pid, "prj-bind-fail")
    assert bind_exc.value.code == "VIDEO_PROVIDER_FAILED"
    disk_map2 = json.loads(map_path.read_text(encoding="utf-8"))
    assert "prj-bind-fail" not in disk_map2.get("projects", {})


def test_slow_delay_3s_and_20s_complete_successfully(tmp_path, monkeypatch):
    """R2-1：真实 3s 与 20s 慢响应视频生成任务均在默认预算内正常落盘 succeeded 且冷读一致。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid = _ensure_profile("studio_slow")
    _register_libtv_provider(pid, "wan2.6-t2v")
    state_path = tmp_path / "srv_slow.json"
    log_path = tmp_path / "cli_slow.log"
    svc, ctx = _setup_service(tmp_path, monkeypatch)
    monkeypatch.setattr(
        video_service_module,
        "download_provider_artifact",
        lambda _u, dest, **_kw: (dest.write_bytes(b"mp4"), 3)[1],
    )
    monkeypatch.setattr(
        svc,
        "_probe",
        lambda _p: {"width": 1280, "height": 720, "duration_seconds": 5.0, "video_codec": "h264"},
    )

    # 1. 真实 3s 慢延迟视频生成（node_sleep=3.0）
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "node_sleep": 3.0,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "result_urls": ["https://cdn.example.invalid/slow-3s.mp4"],
        },
    )
    t0 = time.monotonic()
    created_3s = svc.create_generation(_payload(), "idem-slow-3s", ctx)
    done_3s = _wait_terminal(svc, created_3s["job_id"], ctx, timeout=15.0)
    elapsed_3s = time.monotonic() - t0
    assert elapsed_3s >= 3.0, f"3s 慢延迟用例实际耗时 {elapsed_3s:.2f}s < 3.0s"
    assert done_3s["status"] == "succeeded"
    cold_3s = svc.get_job(created_3s["job_id"], ctx)
    assert cold_3s["status"] == "succeeded"
    assert cold_3s.get("content_url")

    # 2. 真实 20s 慢延迟视频生成（node_sleep=20.0，验证长耗时任务默认预算内稳定完成且 SQLite 冷读一致）
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "node_sleep": 20.0,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "result_urls": ["https://cdn.example.invalid/slow-20s.mp4"],
        },
    )
    t1 = time.monotonic()
    created_20s = svc.create_generation(_payload(), "idem-slow-20s", ctx)
    done_20s = _wait_terminal(svc, created_20s["job_id"], ctx, timeout=35.0)
    elapsed_20s = time.monotonic() - t1
    assert elapsed_20s >= 20.0, f"20s 慢延迟用例实际耗时 {elapsed_20s:.2f}s < 20.0s"
    assert done_20s["status"] == "succeeded"
    cold_svc = VideoTaskService(VideoTaskStore(tmp_path / "video_store"))
    try:
        cold_row = cold_svc.get_job(created_20s["job_id"], ctx)
        assert cold_row["status"] == "succeeded"
        assert cold_row.get("content_url")
    finally:
        cold_svc.shutdown()


def test_slow_delay_20s_preflight_budget_rejects_and_ac6_profile_isolation(
    tmp_path, monkeypatch
):
    """B3/B4：超 20s 预检预算拦截、AC6 删档不回退 default、切默认档案不影响已快照任务。"""
    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    pid_a = _ensure_profile("studio_iso_a")
    pid_b = _ensure_profile("studio_iso_b")
    _register_libtv_provider(pid_a, "wan2.6-t2v")
    state_path = tmp_path / "srv_iso.json"
    log_path = tmp_path / "cli_iso.log"
    svc, ctx = _setup_service(tmp_path, monkeypatch)

    # 1. 超过 20s 预检预算（模拟 status 耗尽预算后剩余 <= 0.5s）→ CLI_COMMAND_TIMEOUT
    _write_profile_cfg(
        pid_a,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
        },
    )
    mono_calls = {"n": 0}
    orig_mono = video_service_module.time.monotonic

    def fake_mono():
        mono_calls["n"] += 1
        # 第一次是 preflight_deadline = monotonic() + 20.0，第二次模拟已过 20.5s
        return 100.0 if mono_calls["n"] == 1 else 120.5

    monkeypatch.setattr(video_service_module.time, "monotonic", fake_mono)
    with pytest.raises(CleanroomException) as budget_exc:
        svc.create_generation(_payload(), "idem-budget-20s", ctx)
    assert budget_exc.value.code == "CLI_COMMAND_TIMEOUT"
    monkeypatch.setattr(video_service_module.time, "monotonic", orig_mono)

    # 3. AC6：切换 Provider 的 cli_profile_id 不影响已创建快照的任务
    _write_profile_cfg(
        pid_a,
        {
            "logged_in": True,
            "log_path": str(log_path),
            "server_state_path": str(state_path),
            "result_urls": ["https://cdn.example.invalid/iso.mp4"],
        },
    )
    monkeypatch.setattr(
        video_service_module,
        "download_provider_artifact",
        lambda _u, dest, **_kw: (dest.write_bytes(b"mp4"), 3)[1],
    )
    monkeypatch.setattr(
        svc,
        "_probe",
        lambda _p: {"width": 1280, "height": 720, "duration_seconds": 5.0, "video_codec": "h264"},
    )
    # 先把任务暂停在入队前再切换 Provider，验证 worker 仍使用快照的 pid_a
    orig_schedule = svc.schedule
    scheduled_ids: list[str] = []
    monkeypatch.setattr(svc, "schedule", lambda jid: scheduled_ids.append(jid))
    job_iso = svc.create_generation(_payload(), "idem-iso-snap", ctx)
    # 切换 Provider 到 pid_b
    cur_ver = ProviderService().get_snapshot().revision
    ProviderService().replace(
        [
            {
                "id": "libtv-main",
                "name": "LibTV 主账户",
                "base_url": "",
                "protocol": "libtv",
                "video_protocol": "libtv_cli",
                "cli_profile_id": pid_b,
                "video_models": ["wan2.6-t2v"],
            }
        ],
        cur_ver,
    )
    log_path.write_text("", encoding="utf-8")
    monkeypatch.setattr(svc, "schedule", orig_schedule)
    svc.schedule(job_iso["job_id"])
    done_iso = _wait_terminal(svc, job_iso["job_id"], ctx)
    assert done_iso["status"] == "succeeded", done_iso
    iso_entries = [
        json.loads(line)
        for line in log_path.read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    expected_home_a = Path(cli_libtv.build_libtv_env(pid_a)["HOME"]).resolve()
    assert any(Path(e["home"]).resolve() == expected_home_a for e in iso_entries)

    # 4. AC6：任务入队后目标档案被删除 → 干净失败且绝不回退 default
    created_del = cli_libtv.create_profile_payload("待删临时号", cli_profiles.read_metadata(cli_libtv.PROVIDER)["version"])
    pid_del = created_del["profile"]["profile_id"]
    ver_del = created_del["version"]
    _write_profile_cfg(pid_del, {"logged_in": True})
    cur_ver2 = ProviderService().get_snapshot().revision
    ProviderService().replace(
        [
            {
                "id": "libtv-main",
                "name": "LibTV 主账户",
                "base_url": "",
                "protocol": "libtv",
                "video_protocol": "libtv_cli",
                "cli_profile_id": pid_del,
                "video_models": ["wan2.6-t2v"],
            }
        ],
        cur_ver2,
    )
    monkeypatch.setattr(svc, "schedule", lambda jid: scheduled_ids.append(jid))
    job_del = svc.create_generation(_payload(), "idem-iso-del", ctx)
    # 在 worker 启动前删除档案
    cli_libtv.delete_profile_payload(pid_del, ver_del)
    monkeypatch.setattr(svc, "schedule", orig_schedule)
    svc.schedule(job_del["job_id"])
    done_del = _wait_terminal(svc, job_del["job_id"], ctx)
    assert done_del["status"] == "failed", done_del
    assert done_del["error"]["code"] in {
        "CLI_PROFILE_NOT_FOUND",
        "VIDEO_PROVIDER_CREDENTIALS_MISSING",
    }


def test_http_testclient_providers_models_and_video_tasks_e2e(tmp_path, monkeypatch):
    """B4：真实 FastAPI TestClient 端到端验证 PUT /api/providers（CAS/403/冷读）、GET /api/cli/libtv/models、POST/GET/cancel /api/video-tasks。"""
    from fastapi.testclient import TestClient
    from gw.api import routes_settings
    from gw.api.app import create_app
    from gw.core.auth import require_edit_access

    _install_fake_cli(tmp_path, monkeypatch)
    _enable_cli_execution(monkeypatch, True)
    monkeypatch.setattr(routes_settings, "default_provider_service", ProviderService())
    pid = _ensure_profile("studio_http")
    started_marker = tmp_path / "http_node_started.flag"
    state_path = tmp_path / "srv_http.json"
    _write_profile_cfg(
        pid,
        {
            "logged_in": True,
            "server_state_path": str(state_path),
            "node_sleep": 20,
            "node_started_marker": str(started_marker),
        },
    )

    gov_headers = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "governor"}
    ed_headers = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "editor"}

    with TestClient(create_app(), base_url="https://testserver") as client:
        # 1. GET /api/providers 获取当前版本
        r_get = client.get("/api/providers", headers=gov_headers)
        assert r_get.status_code == 200, r_get.text
        ver = int(r_get.json()["revision"])

        # 2. governor PUT /api/providers 成功 + 冷读核实
        provider_payload = [
            {
                "id": "libtv-http",
                "name": "LibTV HTTP 测试",
                "base_url": "",
                "protocol": "libtv",
                "video_protocol": "libtv_cli",
                "cli_profile_id": pid,
                "video_models": ["wan2.6-t2v"],
            }
        ]
        r_put = client.put(
            f"/api/providers?expected_version={ver}",
            headers=gov_headers,
            json=provider_payload,
        )
        assert r_put.status_code == 200, r_put.text
        new_ver = int(r_put.json()["revision"])
        assert new_ver == ver + 1
        cold_items = ProviderService().get_snapshot().providers
        matched = [p for p in cold_items if p["id"] == "libtv-http"]
        assert len(matched) == 1
        assert matched[0]["video_protocol"] == "libtv_cli"
        assert matched[0]["cli_profile_id"] == pid

        # 3. CAS 旧版本冲突 → 409
        r_cas = client.put(
            f"/api/providers?expected_version={ver}",
            headers=gov_headers,
            json=provider_payload,
        )
        assert r_cas.status_code == 409, r_cas.text

        # 4. editor 修改 cli_profile_id → 403
        edited_payload = [dict(provider_payload[0], cli_profile_id="default")]
        r_ed = client.put(
            f"/api/providers?expected_version={new_ver}",
            headers=ed_headers,
            json=edited_payload,
        )
        assert r_ed.status_code == 403, r_ed.text

        # 5. GET /api/cli/libtv/models?type=video&profile_id=<pid>
        r_models = client.get(
            f"/api/cli/libtv/models?type=video&profile_id={pid}",
            headers=gov_headers,
        )
        assert r_models.status_code == 200, r_models.text
        models_body = r_models.json()
        model_items = (
            models_body
            if isinstance(models_body, list)
            else (models_body.get("models") or models_body.get("items") or [])
        )
        assert any(
            (m.get("key") or m.get("id")) == "wan2.6-t2v"
            for m in model_items
            if isinstance(m, dict)
        ), models_body

        # 6. POST /api/video-tasks + GET + POST cancel
        live_svc = video_service_module.get_video_service()
        orig_validate = live_svc._validate_context
        live_svc._validate_context = lambda *_args: None
        real_owner = live_svc.actor(
            require_edit_access(gov_headers["Authorization"], gov_headers["X-User-Role"])
        )
        monkeypatch.setattr(
            video_service_module.default_projects_service,
            "_get_source_owner_key",
            lambda *_args: real_owner,
        )
        live_svc.store.register_project_owner(PROJECT_ID, real_owner, real_owner)
        try:
            r_post = client.post(
                "/api/video-tasks",
                headers={**gov_headers, "Idempotency-Key": "idem-http-e2e-1"},
                json=_payload(provider_id="libtv-http"),
            )
            assert r_post.status_code == 202, r_post.text
            job_id = r_post.json()["job_id"]

            r_get_job = client.get(f"/api/video-tasks/{job_id}", headers=gov_headers)
            assert r_get_job.status_code == 200, r_get_job.text
            assert r_get_job.json()["job_id"] == job_id

            deadline = time.monotonic() + 10.0
            while time.monotonic() < deadline and not started_marker.exists():
                time.sleep(0.05)
            assert started_marker.exists(), "TestClient 下 libtv node create 应已启动"

            r_cancel = client.post(
                f"/api/video-tasks/{job_id}/cancel",
                headers=gov_headers,
            )
            assert r_cancel.status_code == 200, r_cancel.text
            assert r_cancel.json()["status"] == "canceled"
        finally:
            live_svc._validate_context = orig_validate
