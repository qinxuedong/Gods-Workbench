# syntax=docker/dockerfile:1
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

# Gods-Workbench 生产单进程运行镜像（含 ffmpeg/ffprobe 与精简运行期哈希锁依赖）。

FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    GW_RUNTIME_MODE=prod \
    GW_AUTH_MODE=oidc \
    GW_HOST=0.0.0.0 \
    GW_PORT=2077 \
    LOCALAPPDATA=/var/lib/gods-workbench

WORKDIR /app

# 以可审计、无多余缓存的方式安装 ffmpeg / ffprobe，满足视频抽帧、母带渲染与音频探测需求。
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

# 生产镜像仅安装仓库核验的运行期哈希锁依赖（不含 playwright/pytest/ruff 等测试开发包）。
COPY requirements.runtime.lock.hashes /tmp/requirements.runtime.lock.hashes
RUN python -m pip install --no-cache-dir --require-hashes -r /tmp/requirements.runtime.lock.hashes \
    && rm -f /tmp/requirements.runtime.lock.hashes

# 显式复制运行时所需内容，避免把 .git、.local 或宿主数据复制进镜像。
COPY gw ./gw
COPY tools ./tools
COPY web ./web
COPY run.py ./run.py
COPY LICENSE ./LICENSE

# NAS 上以可配置的非 root UID/GID 运行；源码需可读、目录需可遍历。
RUN chmod -R a+rX /app

EXPOSE 2077

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["python", "-c", "import http.client; conn = http.client.HTTPConnection('127.0.0.1', 2077, timeout=2); conn.request('GET', '/healthz'); resp = conn.getresponse(); raise SystemExit(0 if resp.status == 200 else 1)"]

CMD ["python", "run.py", "--prod"]
