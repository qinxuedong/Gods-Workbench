"""C17 System1 通用 Kev HTTP 适配器容器配置契约。"""

from __future__ import annotations

from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = REPO_ROOT / "deploy" / "docker" / "Dockerfile.system1"
COMPOSE_FILE = REPO_ROOT / "deploy" / "docker" / "docker-compose.system1.yml"
SYSTEM1_ENV_FILE = REPO_ROOT / "deploy" / "docker" / ".env.system1.example"


def _compose() -> dict:
    return yaml.safe_load(COMPOSE_FILE.read_text(encoding="utf-8"))


def test_system1_dockerfile_is_generic_cpu_adapter_and_non_root():
    text = DOCKERFILE.read_text(encoding="utf-8")

    assert "FROM python:3.11-slim-bookworm" in text
    assert "PIP_NO_CACHE_DIR=1" in text
    assert "GW_CPU_ONLY=1" in text
    assert "external Kev-compatible inference endpoint" in text
    assert "KEV_MODEL_REVISION" not in text
    assert "/models/kev" not in text
    assert "CUDA_VISIBLE_DEVICES=\"\"" in text
    assert "NVIDIA_VISIBLE_DEVICES=void" in text
    assert "HF_HUB_OFFLINE" not in text
    assert "TRANSFORMERS_OFFLINE" not in text
    assert "USER 10001:10001" in text
    assert "--workers\", \"1\"" in text


def test_system1_compose_declares_one_generic_cpu_service():
    document = _compose()
    service = document["services"]["system1"]

    assert set(document) == {"services", "volumes"}
    assert service["build"] == {
        "context": "../..",
        "dockerfile": "deploy/docker/Dockerfile.system1",
    }
    assert service["image"] == "gods-workbench-system1:local"
    assert service["user"] == "10001:10001"
    assert service["environment"]["GW_CPU_ONLY"] == "1"
    assert service["environment"]["GW_ALLOWED_HOSTS"] == "${GW_ALLOWED_HOSTS:-}"
    assert service["ports"] == ["${SYSTEM1_PORT:-2078}:2077"]
    assert str(service["environment"]["KEV_ENDPOINT"]).startswith("${KEV_ENDPOINT:?")
    assert "KEV_MODEL_FAMILY" not in service["environment"]
    assert "KEV_MODEL_REVISION" not in service["environment"]
    assert "GW_MODEL_OFFLINE" not in service["environment"]
    assert "HF_HUB_OFFLINE" not in service["environment"]
    assert "TRANSFORMERS_OFFLINE" not in service["environment"]
    assert "SYSTEM1_MAX_P95_MS" not in service["environment"]
    assert service["environment"]["CUDA_VISIBLE_DEVICES"] == ""
    assert service["environment"]["NVIDIA_VISIBLE_DEVICES"] == "void"

    assert service["deploy"]["resources"]["limits"] == {
        "cpus": "2.0",
        "memory": "500M",
    }
    assert service["mem_limit"] == "500m"
    assert service["restart"] == "unless-stopped"


def test_system1_compose_does_not_mount_model_weights_and_keeps_runtime_storage():
    document = _compose()
    service = document["services"]["system1"]
    volumes = service["volumes"]

    assert all("/models/kev" not in volume for volume in volumes)
    assert set(document["volumes"]) == {"system1-data"}
    assert "system1-data:/var/lib/GodsWorkbench" in volumes
    assert service["read_only"] is True
    assert service["tmpfs"] == ["/tmp:rw,noexec,nosuid,size=64m"]  # noqa: S108  # 断言 Compose 只读容器 tmpfs 配置契约
    assert service["cap_drop"] == ["ALL"]
    assert service["security_opt"] == ["no-new-privileges:true"]
    assert "gpus" not in service
    assert "runtime" not in service
    assert "devices" not in service


def test_system1_healthcheck_is_local_and_does_not_require_credentials():
    document = _compose()
    service = document["services"]["system1"]
    healthcheck = service["healthcheck"]

    assert healthcheck["test"] == [
        "CMD",
        "python",
        "-c",
        "import urllib.request; urllib.request.urlopen('http://127.0.0.1:2077/healthz', timeout=2)",
    ]
    assert healthcheck["interval"] == "10s"
    assert healthcheck["timeout"] == "3s"
    assert healthcheck["retries"] == 3
    assert healthcheck["start_period"] == "20s"

    text = DOCKERFILE.read_text(encoding="utf-8") + COMPOSE_FILE.read_text(encoding="utf-8")
    forbidden = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "Authorization:")
    assert not any(marker in text for marker in forbidden)


def test_system1_env_example_has_port_host_and_required_kev_endpoint_defaults():
    values = {}
    for line in SYSTEM1_ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#"):
            key, separator, value = line.partition("=")
            assert separator
            values[key] = value

    assert values["SYSTEM1_PORT"] == "2078"
    assert values["GW_ALLOWED_HOSTS"] == "nas.example.invalid"
    assert values["KEV_ENDPOINT"] == "http://kev.example.invalid/v1/systemone"
