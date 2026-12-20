<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/gods-workbench-logo-inverted.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/brand/gods-workbench-logo.svg">
  <img src="docs/assets/brand/gods-workbench-logo.svg" alt="Gods' Workbench Logo" width="520">
</picture>

<h3>A local-first, end-to-end intelligent creation &amp; digital asset workbench for AI creators and teams</h3>

<p>
  <a href="https://qinxuedong.github.io/Gods-Workbench-Site/?lang=en"><strong>🌐 Official Website</strong></a>
  &nbsp;·&nbsp;
  <a href="https://github.com/qinxuedong/Gods-Workbench/releases/tag/v0.2.0"><strong>📦 v0.2.0 Release Notes</strong></a>
  &nbsp;·&nbsp;
  <a href="README.md"><strong>📖 中文说明</strong></a>
</p>

[![Release](https://img.shields.io/badge/Release-v0.2.0%20(MVP1)-F59E0B.svg)](https://github.com/qinxuedong/Gods-Workbench/releases/tag/v0.2.0)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB.svg?logo=python&logoColor=white)](https://www.python.org/)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115%2B-009688.svg?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![License](https://img.shields.io/badge/License-FSL--1.1--Apache--2.0-D22128.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-0078D6.svg)](#-quick-start)
[![Architecture](https://img.shields.io/badge/Design-Local--First-success.svg)](#-three-state-isolation--data-sovereignty)

</div>

---

> [!IMPORTANT]
> **Core Philosophy: Metadata Management, Unified Asset ID. Everything revolves around user assets, ensuring every generation process and output becomes a reusable, enduring digital asset.**

<div align="center">
  <img src="docs/assets/brand/gods-workbench-github-banner.svg" alt="Gods' Workbench Banner" width="760">
</div>

---

## 📖 Overview

In generative AI multimedia workflows, creations scattered across chat threads and temporary folders quickly lose their prompts, parameters, and lineage. **Gods-Workbench (神工坊)** is a **local-first** workbench engineered for creator workstations (Windows / macOS) and self-hosted team servers (such as NAS). Built on a single-process **Python 3.11 + FastAPI** backend and a **buildless native dark-gold web frontend**, it unifies an asset registry, spatial canvas, workflow bridges, episodic pipelines, and media tasks on port `2077` with zero mandatory cloud dependency.

---

## 💡 Core Capabilities (v0.2.0 / MVP1)

| Pillar | Key Capabilities &amp; Engineering Baseline |
| :--- | :--- |
| **🗄️ 200K+ Asset Engine** | Primary storage runs on single-file **`asset_registry.sqlite3`** (WAL + row-level incremental transactions; legacy JSON kept as read-only cold backup), with hardware/storage concurrency auto-tuning, cross-root fingerprint/vector reuse, and resumable long-video watchdog leases. |
| **🪪 Unified Asset ID &amp; Search** | Deterministic monotonic IDs (`local_NNNN`, `prj-p-{namespace}-{seq}`) remain intact across renames and moves; hybrid **FTS5 + `sqlite-vec`** shot semantic recall, 3x3 storyboard preview, and a standalone Font Workspace (local SFNT + Google/Noto + CN open-source font indexes). |
| **🎨 Canvas &amp; Workflow Bridges** | Spatial reference canvas (`god-canvas`) with unified 16:9 video player cards, Coverflow master viewer, and document editor console; ComfyUI / RunningHub / LiblibAI workflow parsing, native conversion, and artifact recovery. |
| **🔒 CAS Concurrency &amp; Sovereignty** | Every critical write enforces `expected_version` optimistic concurrency control (HTTP 409 on conflict); strict 3-state filesystem isolation, zero hidden telemetry, and local SQLite auth with one-time recovery codes. |

---

## 🚀 Quick Start

### Prerequisites
- **OS**: Windows 10/11 (recommended), macOS, or Linux (including NAS volumes)
- **Runtime**: Python 3.11+, modern Chromium-based browser (Chrome, Edge, Brave, etc.)
- **Optional Tools**: `ffmpeg` / `ffprobe` (media processing), `yt-dlp` (web asset collection via `GW_YTDLP_PATH`)

### 1. Clone &amp; Install

```powershell
git clone https://github.com/qinxuedong/Gods-Workbench.git
cd Gods-Workbench

python -m venv .venv
.venv\Scripts\activate

# Standard install
python -m pip install -r requirements.txt

# Hash-verified production install (optional)
python -m pip install --require-hashes -r requirements.lock.hashes
```

<details>
<summary>Optional: Enable Local Shot Semantic Vector Search (<code>sqlite-vec</code> + CLIP Weights)</summary>

Run with the same Python environment before launching the target instance:

```powershell
python -m pip install --require-hashes -r requirements-embedding.lock
python -m gw.asset_registry.prefetch_weights
```

- Targets the dev root by default; pass `--prod` for production instances (or `--test` with matching `GW_DATA_DIR`, `GW_LOCAL_AUTH_DB`, and `GW_VIDEO_DATA_DIR`).
- Initial prefetch downloads weights into `data/models/embeddings`; subsequent runs for the same revision work offline.

</details>

### 2. Launch

```powershell
# Option 1: Windows one-click production launch
start.bat

# Option 2: CLI production mode (data isolated in user AppData)
python run.py --prod --open-browser

# Option 3: Development sandbox mode (isolated in .local/runtime-dev/)
python run.py
```

> **Desktop Client**: This public core repository hosts the FastAPI server and native web frontend (`gw/` + `web/` + `run.py` / `start.bat`). The Tauri desktop shell and Windows installer live in the companion repository [`qinxuedong/Gods-Workbench-Desktop`](https://github.com/qinxuedong/Gods-Workbench-Desktop), following the [Desktop Compatibility Contract](docs/guides/DESKTOP-COMPATIBILITY-CONTRACT.md).

---

## 💾 Three-State Isolation &amp; Data Sovereignty

Gods-Workbench enforces strict filesystem isolation across Production, Development, and Test modes with reparse-point / symlink traversal guards:

```text
Production Data Root (Windows default: %LOCALAPPDATA%\GodsWorkbench\)
├── data/
│   ├── asset_registry.sqlite3          # Primary asset registry (WAL row-level writes)
│   ├── asset_registry_search.sqlite3   # FTS5 full-text + sqlite-vec shot vectors
│   ├── team_messages.sqlite3           # Team governance state &amp; messages
│   └── runtime.sqlite3                 # Agent runtime isolated storage
├── auth/
│   └── auth.sqlite3                    # Local accounts &amp; persistent sessions
└── video/
    └── video_tasks.sqlite3             # Async video task queue &amp; media cache
```

- **Production (`--prod`)**: Stored under `%LOCALAPPDATA%\GodsWorkbench\` (or an absolute mounted volume on Linux/NAS). Code updates or branch switches never touch user data.
- **Development Sandbox (default)**: Stored in `.local/runtime-dev/` (protected by `.gitignore`).
- **Test (`pytest`)**: Ephemeral per-test `tmp_path` directories.

---

## ⚙️ CLI Flags &amp; Advanced Configuration

<details>
<summary>Expand: CLI Arguments (<code>run.py</code>)</summary>

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--prod` | `False` | Use the production data root outside the git working tree |
| `--open-browser` | `False` | Open the default browser once `/healthz` reports ready |
| `--port <PORT>` | `2077` | Bind a custom port (e.g., `2078` for a parallel instance) |
| `--migrate` | `False` | One-time copy-only migration from legacy storage into production root |
| `--reset <TARGET>` | - | Explicitly clear an allowed target inside `.local/runtime-dev/` |

</details>

<details>
<summary>Expand: Workflow Bridges (RunningHub / ComfyUI / LiblibAI)</summary>

1. **RunningHub Output Host Allowlist (`GW_WORKFLOW_OUTPUT_HOSTS`)**:
   - Defaults to `rh-images-tos.xiaoyaoyou.com,rh-images.xiaoyaoyou.com` when unset; setting this variable replaces the defaults verbatim.
   - Only HTTPS port 443 and up to 3 verified redirects are allowed (supports Clash fake-ip `198.18.0.0/15`; loopback, private, and metadata IPs are always rejected).
   - Execution and artifact collection are tracked separately: failed downloads leave `execution_status=completed` and `collection_status=partial_failed`, allowing safe retry via the original `job_id` without re-billing generation.
2. **ComfyUI API-to-Native Conversion**:
   - Fetches node schemas from ComfyUI `/object_info` when missing; fails closed with `NODE_SCHEMA_REQUIRED` or `UNSUPPORTED_WIDGET_MAPPING` rather than guessing parameters.
3. **LiblibAI Environment Variables**:
   - Enabled explicitly with `GW_LIBLIB_FETCH_ENABLED=1`, alongside `GW_LIBLIB_URL`, `GW_LIBLIB_API_KEY`, and `GW_LIBLIB_TIMEOUT_SECONDS`.

</details>

<details>
<summary>Expand: Media Tools (<code>GW_FFMPEG</code>) &amp; Authentication (<code>GW_AUTH_MODE</code>)</summary>

1. **FFmpeg Resolution (`GW_FFMPEG`)**:
   - Falls back to `PATH` when unset; when set to a directory, both `ffmpeg` and `ffprobe` must exist or requests fail closed with HTTP 503 (never silently falling back to `PATH`). Check via `GET /api/media/ffmpeg-doctor`.
2. **Authentication Modes (`GW_AUTH_MODE`)**:
   - `local_account` (default, SQLite accounts + persistent sessions), `local` (isolated dev/test on loopback only), `oidc` (external IdP).
   - `local_account` issues 8 one-time recovery codes (`RC-xxxxxxxx-...`) on setup and provides local CLI recovery: `python -m gw.core.local_accounts_cli reset-password`.

</details>

---

## 📄 License &amp; Notices

- **Main Source License**: [**FSL-1.1-Apache-2.0**](LICENSE) (Functional Source License, Version 1.1, Apache 2.0 Future License; Licensor: `qinxuedong`, Effective Date: `2026-11-26`, Change Date: `2028-11-26`, automatically converting to Apache License 2.0 after two years).
- **Trademarks &amp; Branding**: See [`NOTICE`](NOTICE) for trademark retention terms covering "神工坊", "Gods' Workbench", and brand marks.
- **CLA &amp; Third-Party Notices**: Contributors must agree to [`CLA.md`](CLA.md). Third-party dependencies, fonts, and indexes are documented in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
- **Commercial Licensing**: `343996519@qq.com` / `qinxuedong321@gmail.com`

---

## 💖 Support & Sponsors

If **Gods-Workbench** helps your creative workflow, consider supporting ongoing development and maintenance via Afdian (all contributions go toward R&D, multi-model testing, and infrastructure):

[![Sponsor on Afdian](https://img.shields.io/badge/Afdian-Sponsor%20Project-946ce6?style=for-the-badge)](https://ifdian.net/a/godsworkbench)

- **Acknowledgment**: Leave your GitHub ID or preferred display name in the sponsorship note—your name will be synced automatically to the list below.
- **Early Supporter Appreciation**: Your sponsorship record is retained long-term as a basis for voluntary creator appreciation perks if commercial or value-added services are introduced in the future (not an investment or profit-sharing commitment).

### Sponsors

<!-- SPONSORS:START -->
_No sponsors yet — be the first to support the project!_
<!-- SPONSORS:END -->

---

## 📈 Star History

[![Star History Chart](https://api.star-history.com/svg?repos=qinxuedong/Gods-Workbench&type=Date)](https://star-history.com/#qinxuedong/Gods-Workbench&Date)

<div align="center">
  <sub>Made with ❤️ for AI Creators and Digital Artisans.</sub>
</div>
