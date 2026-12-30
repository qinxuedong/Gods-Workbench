import { readCssAggregate } from './css-aggregate.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync, spawn} from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepo = (rel) => String(rel).endsWith('.css') ? readCssAggregate(path.join(ROOT, rel)) : readFileSync(path.join(ROOT, rel), 'utf8');
const TOKEN_VAR = 'tests/frontend/qin-783-asset-detail-light-theme.test.mjs';

function extractDetailLightThemeBlock(css) {
  const anchor = 'html[data-theme="light"] body.gw-signal.gw-page--asset-manager .registry-content .registry-card.active';
  const start = css.indexOf(anchor);
  assert.ok(start >= 0, 'asset-vault.css 缺少详情与卡片亮色规则段首条选择器');
  return css.slice(start).replace(/\/\*[\s\S]*?\*\//g, '');
}

test('QIN-783 静态门禁: 详情查看器与图片编辑器亮色块全带主题前缀且零裸 hex / signal-flow', () => {
  const css = readRepo('web/css/pages/asset-vault.css');
  const block = extractDetailLightThemeBlock(css);
  assert.ok(block.length > 4000, '亮色规则段不应为空或过短');
  assert.ok(!block.includes('signal-flow'), '亮色规则段禁止使用 signal-flow');
  assert.equal((block.match(/(?<![0-9a-fA-F])#[0-9a-fA-F]{6}\b/g) || []).length, 0, '亮色规则段禁止裸 6 位 hex');
  const selectors = block.split('{').slice(0, -1).map((seg) => seg.slice(seg.lastIndexOf('}') + 1).trim()).filter(Boolean);
  for (const sel of selectors) {
    assert.ok(sel.includes('html[data-theme="light"]'), `详情亮色选择器必须限定亮色主题，防止暗色回退：${sel.slice(0, 120)}`);
  }
  for (const required of [
    '.asset-detail-stage',
    '.asset-detail-media-canvas-toolbar',
    '.asset-detail-audio-stage',
    '.asset-detail-video-dock',
    '.registry-lut-thumb',
    '.asset-detail-media-library-grid article > b',
    '.asset-image-editor .asset-image-editor-shell button.hw-btn',
    '.asset-image-editor .gw-coverflow--embedded .gw-coverflow-canvas',
    '.asset-detail-image-versions',
  ]) {
    assert.ok(block.includes(required), `亮色规则段缺少关键选择器 ${required}`);
  }
});

test('QIN-783 静态门禁: 未归属弹窗遮罩/面板分离、布局类与原生 select 基线保持', () => {
  const js = readRepo('web/js/controllers/assets-controller.js');
  const selectLine = js.split(/\r?\n/).find((line) => line.includes('<select data-move-project')) || '';
  assert.ok(selectLine.includes('<select data-move-project'), 'assets-controller.js 必须保留未归属行内 <select data-move-project 控件');
  assert.ok(selectLine.includes('style="width:152px;"'), '未归属行内原生 select 必须保留内联 width:152px 供 GWNativeSelect 桥接');
  assert.ok(js.includes("dialog.className = 'unassigned-inbox-scrim'"), '未归属根节点必须是独立遮罩类，不得再挂 role="dialog" 被全局 dialog 规则刷白');
  assert.ok(!/dialog\.setAttribute\(['"]role['"]\s*,\s*['"]dialog['"]\)/.test(js), '未归属遮罩根节点不得直接设置 role="dialog"');
  assert.ok(js.includes('class="unassigned-inbox-panel" role="dialog" aria-modal="true" aria-labelledby="unassignedInboxTitle"'), '内层浮动面板必须持有 dialog 语义');
  assert.ok(js.includes('unassigned-inbox-row-main') && js.includes('unassigned-inbox-name') && js.includes('unassigned-inbox-origin'), '行结构与来源标签类必须存在');
  assert.ok(js.includes("正在读取未归属资产…") && js.includes('aria-busy'), '未归属弹窗必须提供可读加载文案与 aria-busy 无障碍状态');
  assert.ok(js.includes('setInboxStatus(message, {isError: true})') || js.includes('setInboxStatus(message, { isError: true })'), '未归属读取失败必须把错误状态写入可读状态区');
  assert.ok(!js.includes('bg-[#0b0d12]') && !js.includes('text-slate-400'), '未归属列表不得回退硬编码暗色/低对比工具类');

  const html = readRepo('web/pages/assets.html');
  const styleMatch = html.match(/<style\s+id="gwQin783UnassignedInbox">[\s\S]*?<\/style>/);
  assert.ok(styleMatch, 'web/pages/assets.html 必须包含 id="gwQin783UnassignedInbox" 的未归属内联样式块');
  const style = styleMatch[0];
  assert.ok(style.includes('id="gwQin783UnassignedInbox"'), '未归属内联样式块必须带唯一 id');
  for (const sel of ['.unassigned-inbox-scrim', '.unassigned-inbox-panel', '.unassigned-inbox-row', '.unassigned-inbox-name', '.unassigned-inbox-origin', '.unassigned-inbox-empty']) {
    assert.ok(style.includes(sel), `未归属内联样式缺少 ${sel}`);
  }
  assert.ok(style.includes('flex: 0 0 152px;'), '未归属下拉外壳必须锁定 152px 弹性宽度');
  assert.ok(style.includes('width: 152px !important;'), '未归属下拉外壳必须锁定 152px 宽度');
  assert.ok(style.includes('html[data-theme="light"]'), '未归属样式必须支持亮色主题');
  assert.ok(style.includes('background: rgb(11 13 18);') && style.includes('color: rgb(237 218 179);'), '未归属样式必须以暗色语义为基线，亮色仅做主题覆盖');
  assert.ok(!style.includes('signal-flow'), '未归属样式禁止使用 signal-flow');
});

test('QIN-783 自包含守护: node-files.txt 登记唯一且不引用本地私有路径', () => {
  const manifest = readRepo('tests/frontend/node-files.txt').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  assert.equal(manifest.filter((x) => x === TOKEN_VAR).length, 1, `${TOKEN_VAR} 必须在 node-files.txt 中登记且仅一次`);
  const selfSrc = readRepo(TOKEN_VAR);
  assert.ok(!/^[A-Za-z]:\\/.test(selfSrc) && !/[A-Za-z]:\\\\/.test(selfSrc) && !selfSrc.includes('.local/' + 'qa') && !selfSrc.includes('.local/' + 'agent_tasks'), '入库测试不得硬编码本地绝对路径或私有目录');
  assert.ok(!selfSrc.includes('https://' + 'cdn.') && !selfSrc.includes('http://' + 'cdn.'), '不得引用外部 CDN');
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const PREFLIGHT_PY = String.raw`import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少资产库亮色验收运行时依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((path for path in candidates if os.path.isfile(path)), None)
if not chrome:
    from pathlib import Path
    pw_cache = Path.home() / 'AppData' / 'Local' / 'ms-playwright'
    cache2 = Path.home() / '.cache' / 'ms-playwright'
    if not (pw_cache.is_dir() or cache2.is_dir()):
        raise SystemExit('未找到系统 Chrome 或 Playwright Chromium 缓存')`;

function makeBrowserSkip() {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', PREFLIGHT_PY], {cwd: ROOT, encoding: 'utf8', timeout: 60_000});
  if (pre.status !== 0) {
    return `当前运行环境未提供 fastapi/Playwright/gw 或 Chrome 运行时（沿用 qin-685 预检口径），浏览器验收未执行：${(pre.stderr || pre.stdout || '').trim()}`;
  }
  return false;
}

function runPythonSuite(scriptText, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, ['-u', '-'], {
      cwd: ROOT,
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONDONTWRITEBYTECODE: '1',
        GW_RUNTIME_MODE: 'test',
        GW_AUTH_MODE: 'local',
        GW_DISABLE_AGENT_INTEGRATION: '1',
        GW_TEST_ALLOW_CSP_UNSAFE_EVAL: '1',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.on('error', () => {});
    child.stdin.end(scriptText, 'utf8');
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try { child.kill('SIGKILL'); } catch {}
        reject(new Error(`QIN-783 浏览器测试超时（>${timeoutMs}ms）：\n${stdout.slice(-4000)}\n${stderr.slice(-2000)}`));
      }
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      stdout += d;
      for (const line of String(d).split(/\r?\n/)) {
        if (line.startsWith('QIN783-')) process.stdout.write(line + '\n');
      }
    });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({code, stdout, stderr});
    });
  });
}

const BROWSER_SKIP = makeBrowserSkip();

const PY_SCRIPT = String.raw`
import asyncio
import base64
import io
import json
import os
import struct
import sys
import tempfile
import wave
import zlib
from pathlib import Path
from urllib.parse import quote, urlsplit

REPO = Path.cwd()
os.chdir(REPO)
sys.path.insert(0, str(REPO))

_TMP_CTX = tempfile.TemporaryDirectory(prefix="qin783-", ignore_cleanup_errors=True)
TMP_ROOT = Path(_TMP_CTX.name)
for _k in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
    os.environ.pop(_k, None)
os.environ.pop("GW_ALLOWED_ROOTS", None)
os.environ["PYTEST_XDIST_WORKER"] = "q783_" + str(os.getpid())
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(TMP_ROOT / "data"),
    "GW_LOCAL_AUTH_DB": str(TMP_ROOT / "data" / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DATA_DIR": str(TMP_ROOT / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
    "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
})

from fastapi.testclient import TestClient
from playwright.async_api import async_playwright
from gw.api.app import create_app
from gw.asset_registry import repository as asset_repo

ORIGIN = "http://testserver"
AUTH = {"Authorization": "Bearer cleanroom-test", "X-User-Role": "admin", "X-User-Id": "qin783-audit"}
THEME_INIT = """(theme => {
  try {
    localStorage.setItem('studio_theme', theme);
    localStorage.setItem('canvas_theme', theme);
    localStorage.setItem('theme', theme);
  } catch (e) {}
})"""

TINY_MP4_B64 = "__TINY_MP4_B64__"


def png_bytes(w=120, h=80, rgb=(78, 132, 214)):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))

    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")


def wav_bytes(seconds=0.4, rate=16000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"\x00\x00" * int(rate * seconds))
    return buf.getvalue()


def seed_assets(client):
    r = client.post("/api/asset-registry/projects", headers=AUTH, json={"name": "亮色验收项目", "project_type": "film"})
    assert r.status_code in (200, 201), ("project create", r.status_code, r.text[:300])
    body = r.json()
    project_id = body.get("project_id") or body.get("id") or (body.get("project") or {}).get("project_id")
    assert project_id, ("project_id missing", body)

    def upload(filename, data, name, kind):
        r = client.post(
            "/api/asset-registry/assets/import",
            headers=AUTH,
            data={"name": name, "project_id": project_id, "kind": kind},
            files={"file": (filename, data, "application/octet-stream")},
        )
        assert r.status_code == 200, ("upload", kind, r.status_code, r.text[:400])
        return r.json()["asset"]["asset_id"]

    ids = {
        "image": upload("Qwen_Image_2.1_00215.png", png_bytes(), "Qwen_Image_2.1_00215.png", "image"),
        "comfy": upload("Qwen_Comfy_001.png", png_bytes(w=96, h=64, rgb=(196, 138, 82)), "Qwen_Comfy_001.png", "image"),
        "video": upload("drum_loop.mp4", base64.b64decode(TINY_MP4_B64), "排练片段_01.mp4", "video"),
        "audio": upload("ambient.wav", wav_bytes(), "鼓组_环境声.wav", "audio"),
        "text": upload("提示词正文.txt", "一位女鼓手在暖色舞台灯光下演奏，胶片颗粒，35mm。".encode("utf-8"), "女鼓手舞台提示词.txt", "document"),
        "json": upload("workflow_export.json", json.dumps({"nodes": [], "links": []}).encode(), "排练工作流.json", "document"),
        "lut": upload("预设.cube", b'TITLE "Warm"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n', "暖色调.cube", "lut"),
        "model": upload("cube.obj", b"o Cube\nv 0 0 0\nv 1 0 0\nv 0 1 0\nv 0 0 1\nf 1 2 3\nf 1 2 4\nf 1 3 4\nf 2 3 4\n", "测试模型.obj", "model"),
    }

    # 通过注册表状态回写 ComfyUI 生成元数据（与真实嵌入 PNG 元数据归一后的形状一致），
    # 以驱动详情侧栏的提示词/工作流动作按钮与 top-shell 弹窗。
    def seed_comfy_metadata(raw):
        asset = raw["assets"][ids["comfy"]]
        asset["asset_version_id"] = "av_demo_0001"
        asset["team_id"] = "team_demo_0001"
        asset.setdefault("metadata", {})["generation"] = {
            "comfyui": {"has_workflow": True, "has_prompt_graph": True, "source": "embedded"},
            "prompt": "女鼓手，暖色舞台，胶片质感",
            "negative_prompt": "模糊，文字",
            "tool": "comfyui",
            "source": "embed",
            "raw_keys": ["prompt", "workflow"],
            "truncated": False,
        }

    asset_repo.state().mutate(seed_comfy_metadata)
    detail = client.get(f"/api/asset-registry/assets/{ids['comfy']}", headers=AUTH)
    assert detail.status_code == 200, ("comfy detail", detail.status_code, detail.text[:300])
    assert (detail.json().get("asset") or detail.json()).get("metadata", {}).get("generation"), "ComfyUI 生成元数据回写失败"

    # 真实提示词库/分类/条目：/api/prompt-libraries 快照当前不带 items，由测试代理按真实条目合并（见 make_proxy 注释）。
    r = client.post("/api/prompt-libraries", headers=AUTH, json={"name": "亮色验收提示词库", "expected_version": 1})
    assert r.status_code in (200, 201), ("prompt library", r.status_code, r.text[:300])
    lib = r.json()["prompt_library"]
    lib_id = lib["library_id"]
    r = client.post("/api/prompt-libraries/categories", headers=AUTH, json={"library_id": lib_id, "name": "人像", "expected_version": lib["version"]})
    assert r.status_code in (200, 201), ("prompt category", r.status_code, r.text[:300])
    cat = r.json().get("category") or {}
    cat_id = cat.get("category_id") or cat.get("id") or "cat_0001"
    r = client.post("/api/prompt-libraries/items", headers=AUTH, json={
        "library_id": lib_id, "category_id": cat_id, "name": "雨夜鼓手肖像", "scene": "人像封面",
        "positive": "胶片质感，暖色舞台光，35mm，浅景深", "negative": "模糊，文字", "expected_version": 1,
    })
    assert r.status_code in (200, 201), ("prompt item", r.status_code, r.text[:300])

    r = client.post("/api/episode-pipelines", headers=AUTH, json={
        "project_id": project_id, "title": "第一集 · 雨夜排练", "seed": "女鼓手在雨夜走进排练房，灯光昏暗，她敲响第一声鼓。",
    })
    assert r.status_code in (200, 201), ("episode pipeline", r.status_code, r.text[:300])
    pj = r.json()
    pipeline_id = pj.get("pipeline_id") or (pj.get("pipeline") or {}).get("pipeline_id")
    assert pipeline_id, ("pipeline_id missing", pj)

    r = client.post("/api/asset-reviews/sessions", headers=AUTH, json={"asset_id": ids["comfy"], "title": "亮色审阅会话"})
    assert r.status_code in (200, 201), ("review session", r.status_code, r.text[:300])
    review_session_id = (r.json().get("session") or {}).get("session_id")
    assert review_session_id, ("review_session_id missing", r.text[:300])

    items = [
        {"name": "玄凰测试素材_01.png", "kind": "image", "size_bytes": 2048},
        {"name": "未归属超长文件名_20261224_镜头排练场记_第03场_女主近景特写_最终版.png", "kind": "image", "size_bytes": 9999},
        {"name": "玄凰测试素材_03.png", "kind": "image", "size_bytes": 6144},
    ]
    r = client.post("/api/asset-registry/assets/import", headers=AUTH, json={"items": items, "source_kind": "manual"})
    assert r.status_code == 200, ("unassigned import", r.status_code, r.text[:400])
    r = client.get("/api/assets/unassigned?limit=500", headers=AUTH)
    assert r.status_code == 200, ("unassigned inbox", r.status_code, r.text[:300])
    assert len(r.json().get("assets", [])) >= 3, ("unassigned count", r.text[:300])
    return project_id, ids, {"pipeline_id": pipeline_id, "review_session_id": review_session_id}


def make_proxy(client, ids, controls):
    async def proxy(route):
        req = route.request
        parsed = urlsplit(req.url)
        if parsed.hostname != "testserver":
            await route.abort()
            return
        p = parsed.path
        if p == "/api/asset-auth/status":
            await route.fulfill(status=200, content_type="application/json", body=json.dumps({
                "auth_mode": "local", "oidc_ready": False, "authenticated": True,
                "principal": {"user_id": "qin783-audit", "username": "qin783-audit", "role": "admin"},
                "login_available": False, "logout_available": False, "release_authorized": False,
                "trusted_local": {"enabled": False, "established": False, "mode": "disabled"},
            }))
            return
        # 未归属接口状态夹具：真实空响应 / 503 错误 / 延迟加载，用于浏览器验证加载态、错误态与真实空态。
        if p == "/api/assets/unassigned" and controls.get("unassigned_race"):
            race_step = controls["unassigned_race"].pop(0)
            if race_step == "hold_error":
                controls.setdefault("held_unassigned", []).append((route, "error"))
                return
            if race_step == "hold_success":
                controls.setdefault("held_unassigned", []).append((route, "success"))
                return
            if race_step == "error":
                await route.fulfill(status=503, content_type="application/json", body=json.dumps({
                    "detail": {"code": "RACE_STALE_ERROR", "message": "模拟读取失败"},
                }))
                return
        unassigned_mode = controls.get("unassigned")
        if p == "/api/assets/unassigned" and unassigned_mode == "empty":
            await route.fulfill(status=200, content_type="application/json", body=json.dumps({"assets": [], "total": 0}))
            return
        if p == "/api/assets/unassigned" and unassigned_mode == "error":
            await route.fulfill(status=503, content_type="application/json", body=json.dumps({
                "detail": {"code": "ASSET_INBOX_UNAVAILABLE", "message": "模拟读取失败"},
            }))
            return
        if p == "/api/assets/unassigned" and unassigned_mode == "delay":
            await asyncio.sleep(float(controls.get("unassigned_delay", 1.0)))
        # 提示词库快照桥接：前端 bootstrap 读取 libraries[].items，而后端 /api/prompt-libraries 快照只含库与分类；
        # 这里只把真实 /api/prompt-libraries/items 条目并入同一快照，不伪造提示词内容。
        if req.method == "GET" and p == "/api/prompt-libraries":
            snap = client.get("/api/prompt-libraries", headers=AUTH).json()
            items = client.get("/api/prompt-libraries/items", headers=AUTH).json().get("items", [])
            lib = snap.get("library", {})
            for l in lib.get("libraries", []):
                l["id"] = l.get("library_id") or l.get("id") or ""
                l["categories"] = [{**c, "id": c.get("category_id") or c.get("id") or ""} for c in l.get("categories", [])]
                l["items"] = [{
                    "id": it.get("item_id") or it.get("id"), "item_id": it.get("item_id"),
                    "library_id": it.get("library_id"), "category": it.get("category_id") or "custom",
                    "name": it.get("name"), "scene": it.get("scene"), "positive": it.get("positive"),
                    "negative": it.get("negative"), "version": it.get("version"),
                } for it in items if it.get("library_id") == l["id"]]
            await route.fulfill(status=200, content_type="application/json", body=json.dumps(snap))
            return
        # 审阅会话列表桥接：前端按上下文附带 asset_version_id/project_id/team_id 查询参数，而当前后端列表仅按
        # 已存会话字段过滤；种子会话由真实 POST /api/asset-reviews/sessions 创建，这里仅按 asset_id 取回真实列表。
        if req.method == "GET" and p == "/api/asset-reviews/sessions":
            resp = client.get("/api/asset-reviews/sessions?asset_id=" + quote(ids["comfy"]), headers=AUTH)
            await route.fulfill(status=resp.status_code, headers={"content-type": "application/json"}, body=resp.content)
            return
        headers = {k: v for k, v in req.headers.items() if k.lower() in {"accept", "content-type", "if-none-match", "if-modified-since", "range", "x-share-ticket"}}
        if not p.startswith("/api/public/"):
            headers.update(AUTH)
        headers["Origin"] = ORIGIN
        try:
            resp = client.request(req.method, p + (("?" + parsed.query) if parsed.query else ""), headers=headers, content=req.post_data_buffer, follow_redirects=False)
            filtered = {k: v for k, v in resp.headers.items() if k.lower() not in {"content-length", "content-encoding", "transfer-encoding", "connection", "date", "server", "location"}}
            await route.fulfill(status=resp.status_code, headers=filtered, body=resp.content)
        except Exception as exc:
            await route.fulfill(status=502, content_type="text/plain", body=str(exc).encode())
    return proxy


AUDIT_JS = r"""(function (opts) {
  const options = opts || {};
  const frame = options.frame === false ? null : document.getElementById('assetVaultFrame');
  const doc = (frame && frame.contentDocument) || document;
  const win = doc.defaultView || window;
  const rootEl = options.rootSelector ? doc.querySelector(options.rootSelector) : (doc.body || doc.documentElement);
  const scope = rootEl || doc.documentElement;
  const ignoreDarkSelector = options.ignoreDarkSelector || null;
  const SKIP = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'HEAD', 'TITLE', 'NOSCRIPT', 'TEMPLATE', 'BR', 'HR']);
  const DARK_ORB = '.orb-core';
  const LED_SEL = '[class~="led"], [class~="led-dot"], [class*="status-led"], [class*="knob-led"], .lamp-indicator';
  const MEDIA_SEL = 'video, canvas, .share-stage canvas, img, .asset-thumb img, .detail-media img';

  function parseColor(str) {
    if (!str) return null;
    const s = String(str).trim().toLowerCase();
    if (s === 'transparent') return [0, 0, 0, 0];
    if (s[0] === '#') {
      const h = s.slice(1);
      if (h.length === 3) return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 1];
      if (h.length === 6 || h.length === 8) {
        const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
        return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), a];
      }
      return null;
    }
    if (s.startsWith('rgb')) {
      const open = s.indexOf('('), close = s.lastIndexOf(')');
      if (open < 0 || close < 0) return null;
      const inner = s.slice(open + 1, close).replace(/\//g, ' ').replace(/,/g, ' ').trim();
      const parts = inner.split(/\s+/).filter(Boolean);
      if (parts.length < 3) return null;
      const val = (t) => t.endsWith('%') ? parseFloat(t) * 2.55 : parseFloat(t);
      const al = (t) => t === undefined ? 1 : (t.endsWith('%') ? parseFloat(t) / 100 : parseFloat(t));
      const r = val(parts[0]), g = val(parts[1]), b = val(parts[2]), a = al(parts[3]);
      if ([r, g, b, a].some(v => Number.isNaN(v))) return null;
      return [r, g, b, Math.max(0, Math.min(1, a))];
    }
    return null;
  }
  function mixOver(fg, bg) { const a = fg[3]; return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)]; }
  function relLum(rgb) {
    const f = (v) => { const c = Math.max(0, Math.min(255, v)) / 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrastRatio(c1, c2) { const l1 = relLum(c1), l2 = relLum(c2); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
  function gradStops(bgImage, baseRgb) {
    if (!bgImage || bgImage === 'none' || bgImage.indexOf('gradient(') < 0) return null;
    const out = [];
    const re = /(rgba?\([^)]+\)|transparent|#[0-9a-fA-F]{3,8})/g;
    let m;
    while ((m = re.exec(bgImage)) !== null) { const c = parseColor(m[1]); if (!c) continue; out.push(mixOver(c, baseRgb)); }
    return out.length ? out : null;
  }
  function shortSel(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    const cls = [...(el.classList || [])].filter(c => c && !c.startsWith('gw-type-')).slice(0, 4);
    if (cls.length) s += '.' + cls.join('.');
    return s;
  }
  function pathOf(el) {
    const parts = [];
    let n = el;
    while (n && n.nodeType === 1 && parts.length < 6) { parts.unshift(shortSel(n)); n = n.parentElement; }
    return parts.join(' > ');
  }
  function winGet(el) { try { return (el.ownerDocument.defaultView || win).getComputedStyle(el); } catch (e) { return null; } }

  const infoMap = new Map();
  const BASE_BG = parseColor(winGet(doc.documentElement)?.backgroundColor || '') || [255, 255, 255, 1];
  const pageBase = BASE_BG[3] > 0 ? mixOver(BASE_BG, [255, 255, 255]) : [255, 255, 255];
  const darkMap = new Map();
  const contrastMap = new Map();
  let visibleCount = 0;
  const allEls = Array.from(scope.querySelectorAll('*'));
  for (const el of allEls) {
    if (SKIP.has(el.tagName)) continue;
    const cs = winGet(el);
    if (!cs) continue;
    let rect;
    try { rect = el.getBoundingClientRect(); } catch (e) { continue; }
    const pInfo = el.parentElement ? infoMap.get(el.parentElement) : null;
    const pEff = pInfo ? pInfo.effBg : pageBase.slice();
    const parentVisible = pInfo ? pInfo.visible : true;
    const bc = parseColor(cs.backgroundColor) || [0, 0, 0, 0];
    const opacity = parseFloat(cs.opacity || '1');
    const ownVisible = cs.display !== 'none' && cs.visibility !== 'hidden' && cs.display !== 'contents' && !(Number.isFinite(opacity) && opacity <= 0.05) && rect.width > 1 && rect.height > 1;
    const visible = parentVisible && ownVisible;
    const bgAfterColor = bc[3] > 0 ? mixOver(bc, pEff) : pEff.slice();
    const stops = gradStops(cs.backgroundImage, bgAfterColor);
    let effBg = bgAfterColor;
    if (stops && stops.length) effBg = [0, 1, 2].map(i => stops.reduce((a, st) => a + st[i], 0) / stops.length);
    infoMap.set(el, { cs, rect, visible, pEff, effBg });
    if (!visible) continue;
    visibleCount += 1;
    const area = rect.width * rect.height;
    if (area >= 300) {
      const bgComp = bc[3] > 0 ? mixOver(bc, pEff) : null;
      const ownBgDark = bgComp ? (bc[3] >= 0.5 && relLum(bgComp) < 0.09) : false;
      const gradMinLum = stops ? Math.min(...stops.map(st => relLum(st))) : 99;
      const ownGradDark = gradMinLum < 0.09;
      if (ownBgDark || ownGradDark) {
        let exemptReason = null;
        if (el.matches(DARK_ORB)) exemptReason = 'orb-core';
        else if (area <= 400 && el.matches(LED_SEL)) exemptReason = 'led-indicator';
        else if (el.matches(MEDIA_SEL)) exemptReason = 'media-pixel';
        else if (el.closest('video, canvas')) exemptReason = 'media-pixel';
        else if (el.closest('.gw-coverflow--fullscreen')) exemptReason = 'coverflow-fullscreen-darkroom';
        else if (ignoreDarkSelector && el.closest(ignoreDarkSelector)) exemptReason = 'intentional-dark-surface';
        if (!exemptReason) {
          const key = shortSel(el) + '|' + (cs.backgroundImage !== 'none' ? 'grad' : (cs.backgroundColor || ''));
          const item = darkMap.get(key) || { sel: shortSel(el), count: 0, maxArea: 0, sampleBg: cs.backgroundColor, sampleGrad: (cs.backgroundImage || '').slice(0, 100), path: pathOf(el) };
          item.count += 1; item.maxArea = Math.max(item.maxArea, Math.round(area));
          darkMap.set(key, item);
        }
      }
    }
    let ownText = '';
    for (const n of el.childNodes) { if (n.nodeType === 3 && n.textContent && n.textContent.trim()) ownText += n.textContent.trim() + ' '; }
    ownText = ownText.trim();
    if (ownText || el.children.length === 0) {
      const txt = (ownText || el.textContent || '').trim();
      if (txt) {
        if (!el.closest('video, canvas') && !el.matches('option')) {
          const fgRaw = parseColor(cs.color) || [30, 32, 36, 1];
          let cumOp = Number.isFinite(opacity) ? opacity : 1; for (let opNode = el.parentElement; opNode; opNode = opNode.parentElement) { const opCs = winGet(opNode); if (opCs) cumOp *= parseFloat(opCs.opacity || '1'); } const fgComp = mixOver([fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * Math.max(0, Math.min(1, cumOp))], effBg);
          const ratio = contrastRatio(fgComp, effBg);
          if (ratio < 4.5) {
            const key = shortSel(el) + '|' + cs.color + '|' + Math.round(effBg[0]) + ',' + Math.round(effBg[1]) + ',' + Math.round(effBg[2]);
            const item = contrastMap.get(key) || { sel: shortSel(el), count: 0, minRatio: 99, fg: cs.color, bgSample: 'rgb(' + effBg.map(v => Math.round(v)).join(',') + ')', path: pathOf(el), text: txt.replace(/\s+/g, ' ').slice(0, 45) };
            item.count += 1; item.minRatio = Math.min(item.minRatio, Number(ratio.toFixed(2)));
            contrastMap.set(key, item);
          }
        }
      }
    }
  }
  return {
    root: shortSel(scope),
    visibleCount,
    darkTotal: [...darkMap.values()].reduce((s, x) => s + x.count, 0),
    contrastTotal: [...contrastMap.values()].reduce((s, x) => s + x.count, 0),
    darkSurfaces: [...darkMap.values()].sort((a, b) => b.maxArea - a.maxArea).slice(0, 25),
    contrastIssues: [...contrastMap.values()].sort((a, b) => a.minRatio - b.minRatio).slice(0, 30),
  };
})"""


async def launch_chrome(pw):
    try:
        return await pw.chromium.launch(channel="chrome", headless=True)
    except Exception:
        return await pw.chromium.launch(headless=True)


def clean_audit(a, tag, failures, require_root=None, check_dark=True):
    if a.get("auditError"):
        failures.append({"tag": tag + "/auditError", "detail": a["auditError"]})
        return
    if require_root and require_root not in str(a.get("root", "")):
        failures.append({"tag": tag + "/rootMismatch", "detail": a.get("root")})
    if check_dark and a.get("darkTotal") != 0:
        failures.append({"tag": tag + "/darkSurfaces", "detail": a.get("darkSurfaces", [])[:5]})
    if a.get("contrastTotal") != 0:
        failures.append({"tag": tag + "/contrastIssues", "detail": a.get("contrastIssues", [])[:5]})
    if a.get("visibleCount", 0) <= 0:
        failures.append({"tag": tag + "/emptyScope", "detail": a.get("root")})


async def boot(page, theme="light"):
    await page.goto(f"{ORIGIN}/static/pages/assets.html", wait_until="domcontentloaded", timeout=30000)
    frame = None
    for _ in range(70):
        for f in page.frames:
            if "asset-manager.html" in (f.url or ""):
                try:
                    if await f.evaluate("() => !!document.querySelector('[data-tab=\"projects\"]')"):
                        frame = f
                        break
                except Exception:
                    pass
        if frame is not None:
            break
        await page.wait_for_timeout(300)
    assert frame is not None, "资产库 iframe 未就绪"
    await page.wait_for_timeout(1200)
    return frame


async def wait_cards(frame, minimum=1, timeout_ms=8000):
    waited = 0
    count = 0
    while waited < timeout_ms:
        count = await frame.evaluate("() => document.querySelectorAll('[data-registry-card]').length")
        if count >= minimum:
            return count
        await frame.evaluate("() => 0")
        await frame.evaluate("() => new Promise(r => setTimeout(r, 250))")
        waited += 250
    return count


async def open_viewer(frame, asset_id, failures, tag):
    await frame.evaluate("""(id) => {
      const b = document.querySelector('[data-tab="projects"]');
      if (b) b.click();
    }""", asset_id)
    await frame.evaluate("() => new Promise(r => setTimeout(r, 800))")
    await wait_cards(frame, 4)
    clicked = await frame.evaluate("""(id) => {
      const c = document.querySelector('[data-registry-card="' + id + '"]');
      if (!c) return false;
      c.click();
      return true;
    }""", asset_id)
    if not clicked:
        failures.append({"tag": tag + "/cardMissing", "detail": asset_id})
        return False
    await frame.evaluate("() => new Promise(r => setTimeout(r, 500))")
    await frame.evaluate("""(id) => {
      const c = document.querySelector('[data-registry-card="' + id + '"]');
      if (!c) return;
      c.focus();
      c.dispatchEvent(new KeyboardEvent('keydown', {key: ' ', code: 'Space', bubbles: true, cancelable: true}));
    }""", asset_id)
    for _ in range(20):
        await frame.evaluate("() => new Promise(r => setTimeout(r, 200))")
        if await frame.evaluate("() => !!document.querySelector('.asset-detail-viewer')"):
            break
    return await frame.evaluate("() => !!document.querySelector('.asset-detail-viewer')")


async def audit_dialog(page):
    return await page.evaluate(AUDIT_JS, {"frame": False, "rootSelector": "#unassignedInboxDialog"})


DIALOG_GEO_JS = r"""(() => {
  const root = document.getElementById('unassignedInboxDialog');
  if (!root) return null;
  const panel = root.querySelector('.unassigned-inbox-panel');
  const rows = [...root.querySelectorAll('.unassigned-inbox-row')];
  const row = rows[0];
  const name = row?.querySelector('.unassigned-inbox-name');
  const origin = row?.querySelector('.unassigned-inbox-origin');
  const shell = row?.querySelector('.gw-select-shell');
  const trigger = row?.querySelector('.gw-select-trigger');
  const btn = row?.querySelector('[data-move-asset]');
  const r = (el) => el ? (() => { const b = el.getBoundingClientRect(); return {w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.x), y: Math.round(b.y), right: Math.round(b.right), bottom: Math.round(b.bottom)}; })() : null;
  const pc = panel ? getComputedStyle(panel) : null;
  const nc = name ? getComputedStyle(name) : null;
  const oc = origin ? getComputedStyle(origin) : null;
  const tc = trigger ? getComputedStyle(trigger) : null;
  return {
    panelRole: panel?.getAttribute('role'), panelAria: panel?.getAttribute('aria-modal'),
    rootRole: root.getAttribute('role'),
    panelBg: pc?.backgroundColor, panelColor: pc?.color, panel: r(panel),
    rows: rows.length, row: r(row), name: r(name), nameColor: nc?.color, nameOverflow: nc?.textOverflow, nameWhite: nc?.whiteSpace,
    origin: r(origin), originColor: oc?.color, originWhite: oc?.whiteSpace, originText: origin?.textContent || '',
    shell: r(shell), trigger: r(trigger), triggerBg: tc?.backgroundColor, triggerColor: tc?.color, btn: r(btn),
    panelOverflowX: panel ? panel.scrollWidth > panel.clientWidth + 1 : null,
    rootOverflowX: root.scrollWidth > root.clientWidth + 1,
  };
})()"""


DIALOG_STATE_JS = r"""(() => {
  const root = document.getElementById('unassignedInboxDialog');
  if (!root) return null;
  const panel = root.querySelector('.unassigned-inbox-panel');
  const status = document.getElementById('unassignedInboxStatus');
  const list = root.querySelector('[data-unassigned-list]');
  const empty = list ? list.querySelector('.unassigned-inbox-empty') : null;
  const parse = (s) => { const m = String(s || '').match(/[\d.]+/g) || []; return m.slice(0, 4).map(Number); };
  const rgba = (s) => { const p = parse(s); return p.length >= 3 ? [p[0], p[1], p[2], p.length > 3 ? p[3] : 1] : null; };
  const lum = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const bgOf = (el) => { let n = el; while (n && n !== document.documentElement) { const c = rgba(n.ownerDocument.defaultView.getComputedStyle(n).backgroundColor); if (c && c[3] > 0.05) return c; n = n.parentElement; } return [255, 255, 255, 1]; };
  const ratioOf = (el) => { if (!el) return null; const cs = getComputedStyle(el); const fg = rgba(cs.color); const bg = bgOf(el); if (!fg || !bg) return null; const a = fg[3]; const comp = [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a)]; const L1 = lum(comp), L2 = lum(bg); return Number(((Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)).toFixed(2)); };
  const statusText = status ? (status.textContent || '').trim() : '';
  return {
    panelRole: panel ? panel.getAttribute('role') : null,
    statusText,
    statusError: status ? (status.dataset.error || '') : '',
    statusLoading: status ? (status.dataset.loading || '') : '',
    statusAriaBusy: status ? (status.getAttribute('aria-busy') || '') : '',
    panelAriaBusy: panel ? (panel.getAttribute('aria-busy') || '') : '',
    statusColor: status ? getComputedStyle(status).color : null,
    statusRatio: ratioOf(statusText ? status : null),
    rows: list ? list.querySelectorAll('.unassigned-inbox-row').length : 0,
    emptyText: empty ? (empty.textContent || '').trim() : '',
    emptyVisible: !!empty && empty.getClientRects().length > 0,
    emptyRatio: ratioOf(empty),
  };
})()"""


def parse_rgb(s):
    import re as _re
    nums = [float(x) for x in _re.findall(r"\d+(?:\.\d+)?", s or "")[:3]]
    return nums if len(nums) >= 3 else [0, 0, 0]


def lum(rgb):
    def f(v):
        x = max(0.0, min(255.0, v)) / 255.0
        return x / 12.92 if x <= 0.03928 else ((x + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2])


def parse_rgba(s):
    import re as _re
    nums = [float(x) for x in _re.findall(r"\d+(?:\.\d+)?", s or "")]
    if len(nums) < 3:
        return None
    return nums[:3], (nums[3] if len(nums) >= 4 else 1.0)


def check_dark_bg(tag, value, failures):
    parsed = parse_rgba(value)
    if not parsed:
        failures.append({"tag": tag + "/bgUnparsed", "detail": value})
        return
    rgb, alpha = parsed
    if alpha > 0.4 and lum(rgb) >= 0.15:
        failures.append({"tag": tag + "/notDark", "detail": {"bg": value, "lum": round(lum(rgb), 3)}})


def check_dialog_geo(g, theme, tag, failures, expect_rows=True):
    if not g:
        failures.append({"tag": tag + "/missing", "detail": True})
        return
    if g.get("rootRole") == "dialog" or g.get("panelRole") != "dialog" or g.get("panelAria") != "true":
        failures.append({"tag": tag + "/semantics", "detail": {"rootRole": g.get("rootRole"), "panelRole": g.get("panelRole"), "panelAria": g.get("panelAria")}})
    if theme == "light":
        if lum(parse_rgb(g.get("panelBg"))) <= 0.8:
            failures.append({"tag": tag + "/panelNotLight", "detail": g.get("panelBg")})
        if lum(parse_rgb(g.get("panelColor"))) >= 0.25:
            failures.append({"tag": tag + "/panelTextNotDark", "detail": g.get("panelColor")})
    else:
        if lum(parse_rgb(g.get("panelBg"))) >= 0.15:
            failures.append({"tag": tag + "/panelNotDark", "detail": g.get("panelBg")})
    if expect_rows and g.get("rows", 0) < 1:
        failures.append({"tag": tag + "/noRows", "detail": g.get("rows")})
    if not expect_rows:
        if g.get("panelOverflowX") or g.get("rootOverflowX"):
            failures.append({"tag": tag + "/overflowX", "detail": {"panel": g.get("panel"), "panelOverflowX": g.get("panelOverflowX"), "rootOverflowX": g.get("rootOverflowX")}})
        return
    name = g.get("name") or {}
    origin = g.get("origin") or {}
    shell = g.get("shell") or {}
    if name.get("w", 0) < 100 or name.get("h", 0) <= 0:
        failures.append({"tag": tag + "/nameSqueezed", "detail": name})
    if g.get("nameOverflow") != "ellipsis" or g.get("nameWhite") != "nowrap":
        failures.append({"tag": tag + "/nameStyle", "detail": {"overflow": g.get("nameOverflow"), "white": g.get("nameWhite")}})
    if not (origin.get("h", 0) > 0 and origin.get("h", 0) < 24) or g.get("originWhite") != "nowrap":
        failures.append({"tag": tag + "/originWrapped", "detail": {"origin": origin, "white": g.get("originWhite")}})
    if not (144 <= shell.get("w", 0) <= 160):
        failures.append({"tag": tag + "/selectShellWidth", "detail": shell})
    if g.get("panelOverflowX") or g.get("rootOverflowX"):
        failures.append({"tag": tag + "/overflowX", "detail": {"panel": g.get("panel"), "panelOverflowX": g.get("panelOverflowX"), "rootOverflowX": g.get("rootOverflowX")}})
    if theme == "light":
        if g.get("originColor") and g.get("originText") == "来源未知":
            if lum(parse_rgb(g.get("originColor"))) > 0.3:
                failures.append({"tag": tag + "/originUnknownContrast", "detail": g.get("originColor")})
        btn = g.get("btn") or {}
        if btn.get("right", 0) > (g.get("panel") or {}).get("right", 0) + 1:
            failures.append({"tag": tag + "/btnOverflow", "detail": {"btn": btn, "panel": g.get("panel")}})


async def wait_for(page, target, js, timeout_ms=6000):
    waited = 0
    while waited < timeout_ms:
        if await target.evaluate(js):
            return True
        await page.wait_for_timeout(160)
        waited += 160
    return False


async def close_viewer(frame, page):
    await frame.evaluate("() => { const b = document.querySelector('.asset-detail-viewer [data-detail-viewer-close]'); if (b) b.click(); }")
    await page.wait_for_timeout(350)


async def open_sidebar_tab(frame, page, label):
    clicked = await frame.evaluate("(t) => { const b = [...document.querySelectorAll('.asset-detail-media-sidebar-tabs button')].find(x => (x.textContent || '').trim() === t); if (!b) return false; b.click(); return true; }", label)
    if clicked:
        await page.wait_for_timeout(700)
    return clicked


async def open_unassigned(page, wait_promise=True):
    await page.evaluate("() => { window.GWUnassignedInbox && window.GWUnassignedInbox.close(); }")
    await page.wait_for_timeout(120)
    if wait_promise:
        await page.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.open()")
    else:
        await page.evaluate("() => { window.GWUnassignedInbox && window.GWUnassignedInbox.open(); }")


def check_panel_bounds(geo, theme, width, height, tag, failures):
    if not geo:
        failures.append({"tag": tag + "/geoMissing", "detail": theme})
        return
    panel = geo.get("panel") or {}
    if panel.get("w", 0) <= 0 or panel.get("x", -1) < -1 or panel.get("y", -1) < -1 or panel.get("right", 99999) > width + 1 or panel.get("bottom", 99999) > height + 1:
        failures.append({"tag": tag + "/panelBounds", "detail": {"panel": panel, "viewport": [width, height]}})


async def run_browser(client, ids, meta, project_id, summary):
    failures = []
    controls = {"unassigned": "normal", "unassigned_delay": 1.0}
    views = summary.setdefault("views", {})
    review_ctx = {"asset_id": ids["comfy"], "asset_version_id": "av_demo_0001", "project_id": project_id, "team_id": "team_demo_0001"}
    async with async_playwright() as pw:
        browser = await launch_chrome(pw)
        try:
            proxy = make_proxy(client, ids, controls)
            ctx_light = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx_light.route("**/*", proxy)
            await ctx_light.add_init_script(THEME_INIT + '("light");')
            page = await ctx_light.new_page()

            # 1) 总览 + 提示词详情 + 工作流空态 + 总览选中态
            frame = await boot(page, "light")
            a_overview = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_overview, "overview", failures)
            views["overview"] = {"dark": a_overview.get("darkTotal"), "con": a_overview.get("contrastTotal"), "root": a_overview.get("root")}

            await frame.evaluate("() => document.querySelector('[data-tab=\"prompts\"]').click()")
            await page.wait_for_timeout(900)
            prompt_rows = await frame.evaluate("() => [...document.querySelectorAll('[data-prompt-row]')].map(r => r.dataset.promptRow)")
            if not prompt_rows:
                failures.append({"tag": "prompts/noRows", "detail": True})
            else:
                await frame.evaluate("(id) => { const r = document.querySelector('[data-prompt-row=\"' + id + '\"]'); if (r) r.click(); }", prompt_rows[0])
                await page.wait_for_timeout(500)
            a_prompt = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_prompt, "prompts_tab", failures)
            prompt_detail = await frame.evaluate("() => (document.querySelector('.asset-panel.asset-detail')?.innerText || '').slice(0, 500)")
            if "雨夜鼓手肖像" not in prompt_detail or "正向提示词" not in prompt_detail:
                failures.append({"tag": "prompts/detailMissing", "detail": prompt_detail[:200]})
            views["promptDetail"] = {"dark": a_prompt.get("darkTotal"), "con": a_prompt.get("contrastTotal"), "root": a_prompt.get("root")}

            await frame.evaluate("() => document.querySelector('[data-tab=\"workflows\"]').click()")
            await page.wait_for_timeout(800)
            a_workflows = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_workflows, "workflows_empty", failures)
            wf_text = await frame.evaluate("() => (document.body.innerText || '').slice(0, 1200)")
            views["workflowEmpty"] = {"dark": a_workflows.get("darkTotal"), "con": a_workflows.get("contrastTotal"), "hasEmptyHint": ("暂无" in wf_text or "还没有" in wf_text or "空" in wf_text)}

            await frame.evaluate("() => document.querySelector('[data-tab=\"registry\"]').click()")
            await page.wait_for_timeout(1100)
            a_registry = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_registry, "registry_tab", failures)
            await frame.evaluate("(id) => { const c = document.querySelector('[data-registry-card=\"' + id + '\"]'); if (c) c.click(); }", ids["comfy"])
            await page.wait_for_timeout(700)
            a_registry_sel = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_registry_sel, "registry_selected", failures)
            selected_style = await frame.evaluate("""() => [...document.querySelectorAll('[data-registry-card].active, [data-registry-card].selected')].map(c => { const cs = getComputedStyle(c); return {id: c.dataset.registryCard, bg: cs.backgroundColor, image: cs.backgroundImage}; })""")
            views["registry"] = {"dark": a_registry.get("darkTotal"), "con": a_registry.get("contrastTotal"), "selectedDark": a_registry_sel.get("darkTotal"), "selectedCon": a_registry_sel.get("contrastTotal"), "selectedStyle": selected_style[:3]}

            # 2) ComfyUI 图片快速预览：资产详情/素材库双 tab、全部区块、top-shell 提示词/工作流弹窗
            ok = await open_viewer(frame, ids["comfy"], failures, "comfy")
            if ok:
                await page.wait_for_timeout(700)
                a_comfy = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                clean_audit(a_comfy, "comfy_viewer", failures, require_root="asset-detail-viewer")
                summary.setdefault("viewers", {})["comfy"] = {"dark": a_comfy.get("darkTotal"), "con": a_comfy.get("contrastTotal"), "root": a_comfy.get("root")}
                comfy_side = {}
                for label in ("资产详情", "素材库"):
                    clicked = await open_sidebar_tab(frame, page, label)
                    if not clicked:
                        failures.append({"tag": "comfy_sidebar_missing/" + label, "detail": True})
                        continue
                    a_side = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_side, "comfy_sidebar_" + label, failures, require_root="asset-detail-viewer")
                    comfy_side[label] = {"dark": a_side.get("darkTotal"), "con": a_side.get("contrastTotal")}
                    if label == "资产详情":
                        side_text = await frame.evaluate("() => (document.querySelector('.asset-detail-media-sidebar')?.innerText || '').slice(0, 1200)")
                        for block in ("文件名", "提示词", "工作流", "标签", "内容标签", "关联素材", "原始素材"):
                            if block not in side_text:
                                failures.append({"tag": "comfy_sidebar_block_missing/" + block, "detail": side_text[:300]})
                        for blabel, sel, expected in (("提示词", "[data-comfy-prompt-open]", "生成提示词"), ("工作流", "[data-comfy-workflow-open]", "加载工作流")):
                            btn_exists = await frame.evaluate("(sel) => !!document.querySelector('.asset-detail-viewer ' + sel)", sel)
                            if not btn_exists:
                                failures.append({"tag": "comfy_action_missing/" + blabel, "detail": True})
                                continue
                            await frame.evaluate("(sel) => { const b = document.querySelector('.asset-detail-viewer ' + sel); if (b) b.click(); }", sel)
                            opened = await wait_for(page, page, "() => !!document.querySelector('.hw-modal-backdrop.open')", 4000)
                            if not opened:
                                failures.append({"tag": "comfy_dialog_not_opened/" + blabel, "detail": True})
                                continue
                            a_modal = await page.evaluate(AUDIT_JS, {"frame": False, "rootSelector": ".hw-modal-backdrop"})
                            clean_audit(a_modal, "comfy_dialog_" + blabel, failures, require_root="hw-modal-backdrop")
                            modal_text = await page.evaluate("() => (document.querySelector('.hw-modal-backdrop.open')?.innerText || '').slice(0, 400)")
                            if expected not in modal_text:
                                failures.append({"tag": "comfy_dialog_text/" + blabel, "detail": modal_text[:200]})
                            summary.setdefault("comfyDialogs", {})[blabel] = {"dark": a_modal.get("darkTotal"), "con": a_modal.get("contrastTotal"), "root": a_modal.get("root")}
                            await page.evaluate("() => { const b = document.querySelector('.hw-modal-backdrop.open [data-comfy-dialog-close]'); if (b) b.click(); }")
                            await page.wait_for_timeout(350)
                summary["comfySidebar"] = comfy_side
                await close_viewer(frame, page)

            # 3) 图片查看器：双 tab 侧栏 + 图片编辑器
            ok = await open_viewer(frame, ids["image"], failures, "image")
            if ok:
                a_image = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                clean_audit(a_image, "image_viewer", failures, require_root="asset-detail-viewer")
                summary.setdefault("viewers", {})["image"] = {"dark": a_image.get("darkTotal"), "con": a_image.get("contrastTotal"), "root": a_image.get("root")}
                img_side = {}
                for label in ("资产详情", "素材库"):
                    clicked = await open_sidebar_tab(frame, page, label)
                    if not clicked:
                        failures.append({"tag": "image_sidebar_missing/" + label, "detail": True})
                        continue
                    a_ib = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_ib, "image_sidebar_" + label, failures, require_root="asset-detail-viewer")
                    img_side[label] = {"dark": a_ib.get("darkTotal"), "con": a_ib.get("contrastTotal")}
                summary["imageSidebar"] = img_side
                await frame.evaluate("() => { const b = document.querySelector('[data-detail-media-context-action=\"edit-image\"]'); if (b) b.click(); }")
                editor_ready = await wait_for(page, frame, "() => !!document.querySelector('.asset-image-editor')", 6000)
                if not editor_ready:
                    failures.append({"tag": "image_editor/missing", "detail": True})
                else:
                    await page.wait_for_timeout(1200)
                    a_ed = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-image-editor"})
                    clean_audit(a_ed, "image_editor", failures, require_root="asset-image-editor")
                    a_ed_all = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_ed_all, "image_editor_portal", failures, require_root="asset-detail-viewer")
                    summary["imageEditor"] = {"dark": a_ed.get("darkTotal"), "con": a_ed.get("contrastTotal"), "root": a_ed.get("root")}

            # 4) 视频 / 音频 / 文本（双 tab 侧栏）与模型 / JSON 工作流详情查看器
            frame = await boot(page, "light")
            sidebar_blocks = {}
            for label in ("video", "audio", "text"):
                ok = await open_viewer(frame, ids[label], failures, label)
                if not ok:
                    continue
                await page.wait_for_timeout(500)
                a = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                clean_audit(a, label + "_viewer", failures, require_root="asset-detail-viewer")
                summary.setdefault("viewers", {})[label] = {"dark": a.get("darkTotal"), "con": a.get("contrastTotal"), "root": a.get("root")}
                tabs_info = {}
                if label == "video":
                    # 媒体画布模式（仅图片/视频进入）提供「资产详情/素材库」双 tab 侧栏，两个 tab 全部区块均审计。
                    for tab_label in ("资产详情", "素材库"):
                        clicked = await open_sidebar_tab(frame, page, tab_label)
                        if not clicked:
                            failures.append({"tag": label + "_sidebar_missing/" + tab_label, "detail": True})
                            continue
                        a_tab = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                        clean_audit(a_tab, label + "_sidebar_" + tab_label, failures, require_root="asset-detail-viewer")
                        tabs_info[tab_label] = {"dark": a_tab.get("darkTotal"), "con": a_tab.get("contrastTotal")}
                else:
                    # 音频/文本详情按产品结构不进入媒体画布模式（无「资产详情/素材库」双 tab 侧栏），
                    # 改验其 inspector 详情区全部区块（展开折叠后审计）；文本另验正文控制台初始/错误态。
                    media_tabs = await frame.evaluate("() => [...document.querySelectorAll('.asset-detail-viewer .asset-detail-media-sidebar-tabs button')].map(b => (b.textContent || '').trim())")
                    tabs_info["mediaCanvasTabs"] = media_tabs
                    if label == "audio":
                        await frame.evaluate("() => { const b = document.querySelector('.asset-detail-viewer [data-detail-inspector-toggle]'); if (b && b.getAttribute('aria-expanded') === 'false') b.click(); }")
                    else:
                        await frame.evaluate("() => { const b = document.querySelector('.asset-detail-viewer [data-detail-text-inspector-toggle]'); if (b) b.click(); }")
                    await page.wait_for_timeout(700)
                    a_insp = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_insp, label + "_inspector", failures, require_root="asset-detail-viewer")
                    tabs_info["inspector"] = {"dark": a_insp.get("darkTotal"), "con": a_insp.get("contrastTotal")}
                    insp_text = await frame.evaluate("() => (document.querySelector('.asset-detail-viewer .asset-detail-inspector')?.innerText || '')")
                    need_blocks = ["文件名", "标签", "内容标签", "关联素材"] + (["版本历史"] if label == "text" else [])
                    for block in need_blocks:
                        if block not in insp_text:
                            failures.append({"tag": label + "_inspector_block_missing/" + block, "detail": insp_text[:300]})
                sidebar_blocks[label] = tabs_info
                await close_viewer(frame, page)
            summary["sidebarTabs"] = sidebar_blocks
            for label in ("model", "json"):
                ok = await open_viewer(frame, ids[label], failures, label)
                if not ok:
                    continue
                await page.wait_for_timeout(1300)
                a = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                clean_audit(a, label + "_viewer", failures, require_root="asset-detail-viewer")
                summary.setdefault("viewers", {})[label] = {"dark": a.get("darkTotal"), "con": a.get("contrastTotal"), "root": a.get("root")}
                await close_viewer(frame, page)

            # 5) LUT 页签卡片、选中态与 LUT 详情查看器
            frame = await boot(page, "light")
            await frame.evaluate("() => document.querySelector('[data-tab=\"lut\"]').click()")
            await page.wait_for_timeout(900)
            await wait_cards(frame, 1)
            a_lut_tab = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_lut_tab, "lut_tab", failures)
            lut_ids = await frame.evaluate("() => [...document.querySelectorAll('[data-registry-card]')].map(c => c.dataset.registryCard).slice(0, 3)")
            if lut_ids:
                await frame.evaluate("(id) => { const c = document.querySelector('[data-registry-card=\"' + id + '\"]'); if (c) c.click(); }", lut_ids[0])
                await page.wait_for_timeout(700)
                a_lut_sel = await frame.evaluate(AUDIT_JS, {})
                clean_audit(a_lut_sel, "lut_selected", failures)
                target_lut = lut_ids[1] if len(lut_ids) > 1 else lut_ids[0]
                clicked = await frame.evaluate("(id) => { const c = document.querySelector('[data-registry-card=\"' + id + '\"]'); if (!c) return false; c.click(); return true; }", target_lut)
                await page.wait_for_timeout(500)
                await frame.evaluate("(id) => { const c = document.querySelector('[data-registry-card=\"' + id + '\"]'); if (!c) return; c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', {key: ' ', code: 'Space', bubbles: true, cancelable: true})); }", target_lut)
                opened_lut = await wait_for(page, frame, "() => !!document.querySelector('.asset-detail-viewer')", 4000)
                if not opened_lut:
                    failures.append({"tag": "lut_viewer/notOpened", "detail": clicked})
                else:
                    await page.wait_for_timeout(600)
                    a_lut = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_lut, "lut_viewer", failures, require_root="asset-detail-viewer")
                    summary["viewers"] = summary.get("viewers", {}) | {"lut": {"dark": a_lut.get("darkTotal"), "con": a_lut.get("contrastTotal"), "root": a_lut.get("root")}}
                    await close_viewer(frame, page)
            else:
                failures.append({"tag": "lut_tab/noCards", "detail": True})

            # 6) 审阅批注浮层（真实审阅会话；.review-stage 媒体审阅画布沿用 QIN-772 深色豁免）
            try:
                await frame.evaluate("(ctx) => window.AssetReview && window.AssetReview.open(ctx)", review_ctx)
                review_open = await wait_for(page, frame, "() => !!document.querySelector('#assetReviewLayer.review-open')", 6000)
            except Exception as exc:
                review_open = False
                failures.append({"tag": "review/openError", "detail": str(exc)[:300]})
            if not review_open:
                failures.append({"tag": "review/notOpened", "detail": True})
            else:
                await page.wait_for_timeout(500)
                review_text = await frame.evaluate("() => (document.querySelector('#assetReviewLayer')?.innerText || '').slice(0, 600)")
                if "亮色审阅会话" not in review_text:
                    failures.append({"tag": "review/textMissing", "detail": review_text[:200]})
                a_review = await frame.evaluate(AUDIT_JS, {"rootSelector": "#assetReviewLayer", "ignoreDarkSelector": ".review-stage"})
                clean_audit(a_review, "review_layer", failures, require_root="assetReviewLayer")
                summary["review"] = {"dark": a_review.get("darkTotal"), "con": a_review.get("contrastTotal"), "root": a_review.get("root"), "stageExempt": True}
                await frame.evaluate("() => { const b = document.querySelector('#assetReviewLayer [data-review-close]'); if (b) b.click(); }")
                await page.wait_for_timeout(450)

            # 7) 治理建议抽屉（外壳页脚按钮 -> iframe 抽屉）
            gov_btn = await page.evaluate("() => !!document.querySelector('[data-vault-shell-governance]')")
            if not gov_btn:
                failures.append({"tag": "governance/buttonMissing", "detail": True})
            else:
                await page.evaluate("() => document.querySelector('[data-vault-shell-governance]').click()")
                gov_ready = await wait_for(page, frame, "() => !!document.querySelector('.governance-suggestion-drawer')", 6000)
                if not gov_ready:
                    failures.append({"tag": "governance/notOpened", "detail": True})
                else:
                    a_gov = await frame.evaluate(AUDIT_JS, {"rootSelector": ".governance-suggestion-drawer"})
                    clean_audit(a_gov, "governance_drawer", failures, require_root="governance-suggestion-drawer")
                    summary["governance"] = {"dark": a_gov.get("darkTotal"), "con": a_gov.get("contrastTotal"), "root": a_gov.get("root")}
                    await frame.evaluate("() => document.querySelector('[data-governance-drawer-close]')?.click()")
                    await page.wait_for_timeout(400)

            # 8) 剧集流水线资产详情弹窗（原生 dialog）
            ep = await ctx_light.new_page()
            await ep.goto(f"{ORIGIN}/static/episode-pipeline.html?embedded=1&project_id={project_id}&step=assets", wait_until="load", timeout=30000)
            await ep.wait_for_timeout(2500)
            ep_cards = await ep.evaluate("() => document.querySelectorAll('[data-asset-card]').length")
            if ep_cards < 1:
                failures.append({"tag": "episode/noAssetCards", "detail": ep_cards})
            else:
                await ep.evaluate("() => document.querySelector('[data-asset-card]').dispatchEvent(new MouseEvent('dblclick', {bubbles: true, cancelable: true}))")
                ep_open = await wait_for(ep, ep, "() => { const d = document.getElementById('assetDetailDialog'); return !!(d && d.open); }", 4000)
                if not ep_open:
                    failures.append({"tag": "episode/dialogNotOpened", "detail": True})
                else:
                    await ep.wait_for_timeout(500)
                    a_ep = await ep.evaluate(AUDIT_JS, {"rootSelector": "#assetDetailDialog"})
                    clean_audit(a_ep, "episode_asset_detail", failures, require_root="assetDetailDialog")
                    ep_style = await ep.evaluate("""() => { const d = document.getElementById('assetDetailDialog'); if (!d) return null; const cs = getComputedStyle(d); const pick = (sel) => { const el = d.querySelector(sel); if (!el) return null; const c = getComputedStyle(el); return {bg: c.backgroundColor, color: c.color, border: c.borderColor}; }; return {root: {bg: cs.backgroundColor, color: cs.color}, input: pick('input'), select: pick('select'), textarea: pick('textarea'), media: pick('.asset-detail-media')}; }""")
                    summary["episodeDialog"] = {"dark": a_ep.get("darkTotal"), "con": a_ep.get("contrastTotal"), "root": a_ep.get("root"), "cards": ep_cards, "style": ep_style}
            await ep.close()

            # 9) 暗色主题回归冒烟：检查关键面板计算背景仍为暗色（亮色覆盖规则不得误伤暗色），不重跑全量暗色对比度审计
            ctx_dark = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx_dark.route("**/*", proxy)
            await ctx_dark.add_init_script(THEME_INIT + '("dark");')
            page_d = await ctx_dark.new_page()
            frame_d = await boot(page_d, "dark")

            async def dark_bg(target, selector, tag, label):
                val = await target.evaluate("(sel) => { const el = document.querySelector(sel); return el ? getComputedStyle(el).backgroundColor : null; }", selector)
                check_dark_bg(tag + "/" + label, val, failures)
                return val

            dark_smoke = {}
            dark_smoke["overview"] = {
                "body": await dark_bg(frame_d, "body", "dark_overview", "body"),
                "registry": await dark_bg(frame_d, ".registry-content", "dark_overview", "registry"),
                "card": await dark_bg(frame_d, ".registry-card", "dark_overview", "card"),
            }
            ok = await open_viewer(frame_d, ids["image"], failures, "dark_image")
            if ok:
                await page_d.wait_for_timeout(500)
                dark_probe = await frame_d.evaluate("""() => { const stage = document.querySelector('.asset-detail-viewer .asset-detail-stage'); const cs = stage ? getComputedStyle(stage) : null; const page = document.querySelector('.asset-detail-viewer .asset-detail-viewer-page'); return {stageBg: cs?.backgroundColor || null, pageBg: page ? getComputedStyle(page).backgroundColor : null}; }""")
                summary["darkImageStage"] = dark_probe
                rgb = parse_rgb(dark_probe.get("stageBg"))
                if lum(rgb) >= 0.15:
                    failures.append({"tag": "dark_image/stageNotDark", "detail": dark_probe})
                dark_smoke["imageViewer"] = {"stageBg": dark_probe.get("stageBg"), "pageBg": dark_probe.get("pageBg")}
                await close_viewer(frame_d, page_d)
            ok = await open_viewer(frame_d, ids["video"], failures, "dark_video")
            if ok:
                await page_d.wait_for_timeout(600)
                dark_smoke["videoViewer"] = {
                    "stage": await dark_bg(frame_d, ".asset-detail-viewer .asset-detail-media-canvas-stage, .asset-detail-viewer .asset-detail-stage", "dark_video", "stage"),
                    "sidebar": await dark_bg(frame_d, ".asset-detail-viewer .asset-detail-media-sidebar", "dark_video", "sidebar"),
                    "dock": await dark_bg(frame_d, ".asset-detail-viewer .asset-detail-video-dock", "dark_video", "dock"),
                }
                await close_viewer(frame_d, page_d)
            await page_d.evaluate("() => document.querySelector('[data-vault-shell-governance]')?.click()")
            if await wait_for(page_d, frame_d, "() => !!document.querySelector('.governance-suggestion-drawer')", 6000):
                dark_smoke["governance"] = {
                    "drawer": await dark_bg(frame_d, ".governance-suggestion-drawer", "dark_governance", "drawer"),
                    "card": await dark_bg(frame_d, ".governance-suggestion-card", "dark_governance", "card"),
                }
                await frame_d.evaluate("() => document.querySelector('[data-governance-drawer-close]')?.click()")
                await page_d.wait_for_timeout(350)
            try:
                await frame_d.evaluate("(ctx) => window.AssetReview && window.AssetReview.open(ctx)", review_ctx)
                if await wait_for(page_d, frame_d, "() => !!document.querySelector('#assetReviewLayer.review-open')", 6000):
                    dark_smoke["review"] = {
                        "drawer": await dark_bg(frame_d, "#assetReviewLayer .asset-review-drawer", "dark_review", "drawer"),
                        "thread": await dark_bg(frame_d, "#assetReviewLayer .review-thread", "dark_review", "thread"),
                    }
                    await frame_d.evaluate("() => { const b = document.querySelector('#assetReviewLayer [data-review-close]'); if (b) b.click(); }")
                    await page_d.wait_for_timeout(350)
                else:
                    failures.append({"tag": "dark_review/notOpened", "detail": True})
            except Exception as exc:
                failures.append({"tag": "dark_review/error", "detail": str(exc)[:300]})
            ep_d = await ctx_dark.new_page()
            await ep_d.goto(f"{ORIGIN}/static/episode-pipeline.html?embedded=1&project_id={project_id}&step=assets", wait_until="load", timeout=30000)
            await ep_d.wait_for_timeout(2500)
            if await ep_d.evaluate("() => document.querySelectorAll('[data-asset-card]').length"):
                await ep_d.evaluate("() => document.querySelector('[data-asset-card]').dispatchEvent(new MouseEvent('dblclick', {bubbles: true, cancelable: true}))")
                if await wait_for(ep_d, ep_d, "() => { const d = document.getElementById('assetDetailDialog'); return !!(d && d.open); }", 4000):
                    dark_smoke["episodeDialog"] = {
                        "dialog": await dark_bg(ep_d, "#assetDetailDialog", "dark_episode", "dialog"),
                        "media": await dark_bg(ep_d, "#assetDetailDialog .asset-detail-media", "dark_episode", "media"),
                    }
            await ep_d.close()
            summary["darkSmoke"] = dark_smoke

            # 10) 未归属弹窗：724/900/1440/1920 x light/dark，真实行/真实空响应/503 错误态/慢响应加载态
            widths = [(724, 900), (900, 900), (1440, 960), (1920, 1080)]
            matrix = {}
            for theme, ctx_cur, page_cur in (("light", ctx_light, page), ("dark", ctx_dark, page_d)):
                matrix[theme] = {}
                for width, height in widths:
                    tag_base = "unassigned_" + theme + "_" + str(width)
                    await page_cur.set_viewport_size({"width": width, "height": height})
                    await boot(page_cur, theme)

                    # 10.1 真实行状态
                    controls["unassigned"] = "normal"
                    await open_unassigned(page_cur)
                    rows_ready = await wait_for(page_cur, page_cur, "() => !!document.querySelector('#unassignedInboxDialog .unassigned-inbox-row')", 6000)
                    if not rows_ready:
                        failures.append({"tag": tag_base + "/rowsMissing", "detail": True})
                    a_un = await page_cur.evaluate(AUDIT_JS, {"frame": False, "rootSelector": "#unassignedInboxDialog"})
                    clean_audit(a_un, tag_base, failures, require_root="unassignedInboxDialog", check_dark=(theme == "light"))
                    geo = await page_cur.evaluate(DIALOG_GEO_JS)
                    check_dialog_geo(geo, theme, tag_base, failures)
                    check_panel_bounds(geo, theme, width, height, tag_base, failures)
                    st = await page_cur.evaluate(DIALOG_STATE_JS)
                    if not st or st.get("rows", 0) < 3 or st.get("statusText") != "" or st.get("statusError") != "false" or st.get("panelAriaBusy") != "false" or st.get("statusAriaBusy") != "false":
                        failures.append({"tag": tag_base + "/state", "detail": st})

                    # 10.2 真实空响应路径（代理直接返回空集合，由真实 open()/render() 渲染空态）
                    controls["unassigned"] = "empty"
                    await open_unassigned(page_cur)
                    empty_ready = await wait_for(page_cur, page_cur, "() => { const e = document.querySelector('#unassignedInboxDialog .unassigned-inbox-empty'); return !!(e && e.getClientRects().length); }", 5000)
                    if not empty_ready:
                        failures.append({"tag": tag_base + "_empty/notRendered", "detail": True})
                    a_empty = await page_cur.evaluate(AUDIT_JS, {"frame": False, "rootSelector": "#unassignedInboxDialog"})
                    clean_audit(a_empty, tag_base + "_empty", failures, require_root="unassignedInboxDialog", check_dark=(theme == "light"))
                    geo_empty = await page_cur.evaluate(DIALOG_GEO_JS)
                    check_dialog_geo(geo_empty, theme, tag_base + "_empty", failures, expect_rows=False)
                    check_panel_bounds(geo_empty, theme, width, height, tag_base + "_empty", failures)
                    empty_state = await page_cur.evaluate(DIALOG_STATE_JS)
                    if not empty_state or not empty_state.get("emptyText") or empty_state.get("rows") != 0 or not empty_state.get("emptyVisible") or (empty_state.get("emptyRatio") or 0) < 4.5:
                        failures.append({"tag": tag_base + "_empty/state", "detail": empty_state})

                    # 10.3 503 错误态
                    controls["unassigned"] = "error"
                    await open_unassigned(page_cur)
                    err_ready = await wait_for(page_cur, page_cur, "() => { const s = document.getElementById('unassignedInboxStatus'); return !!(s && s.dataset.error === 'true' && (s.textContent || '').trim()); }", 5000)
                    if not err_ready:
                        failures.append({"tag": tag_base + "_error/notReported", "detail": True})
                    a_err = await page_cur.evaluate(AUDIT_JS, {"frame": False, "rootSelector": "#unassignedInboxDialog"})
                    clean_audit(a_err, tag_base + "_error", failures, require_root="unassignedInboxDialog", check_dark=(theme == "light"))
                    geo_err = await page_cur.evaluate(DIALOG_GEO_JS)
                    check_dialog_geo(geo_err, theme, tag_base + "_error", failures, expect_rows=False)
                    check_panel_bounds(geo_err, theme, width, height, tag_base + "_error", failures)
                    err_state = await page_cur.evaluate(DIALOG_STATE_JS)
                    if not err_state or "无法读取" not in err_state.get("statusText", "") or err_state.get("statusError") != "true" or err_state.get("statusAriaBusy") != "false" or err_state.get("panelAriaBusy") != "false" or err_state.get("rows") != 0 or (err_state.get("statusRatio") or 0) < 4.5:
                        failures.append({"tag": tag_base + "_error/state", "detail": err_state})

                    # 10.4 慢响应加载态（不 await open，检查 loading 文案/aria-busy/对比度，再等真实行渲染）
                    controls["unassigned"] = "delay"
                    controls["unassigned_delay"] = 0.9
                    await open_unassigned(page_cur, wait_promise=False)
                    await page_cur.wait_for_timeout(180)
                    load_state = await page_cur.evaluate(DIALOG_STATE_JS)
                    a_load = await page_cur.evaluate(AUDIT_JS, {"frame": False, "rootSelector": "#unassignedInboxDialog"})
                    clean_audit(a_load, tag_base + "_loading", failures, require_root="unassignedInboxDialog", check_dark=(theme == "light"))
                    geo_load = await page_cur.evaluate(DIALOG_GEO_JS)
                    check_dialog_geo(geo_load, theme, tag_base + "_loading", failures, expect_rows=False)
                    check_panel_bounds(geo_load, theme, width, height, tag_base + "_loading", failures)
                    if not load_state or "正在读取" not in load_state.get("statusText", "") or load_state.get("statusLoading") != "true" or load_state.get("statusAriaBusy") != "true" or load_state.get("panelAriaBusy") != "true" or load_state.get("rows") != 0 or (load_state.get("statusRatio") or 0) < 4.5:
                        failures.append({"tag": tag_base + "_loading/state", "detail": load_state})
                    done_ready = await wait_for(page_cur, page_cur, "() => !!document.querySelector('#unassignedInboxDialog .unassigned-inbox-row')", 6000)
                    done_state = await page_cur.evaluate(DIALOG_STATE_JS)
                    if not done_ready or not done_state or done_state.get("statusText") != "" or done_state.get("statusLoading") != "false" or done_state.get("panelAriaBusy") != "false" or done_state.get("rows", 0) < 3:
                        failures.append({"tag": tag_base + "_loading/doneState", "detail": done_state})
                    await page_cur.evaluate("() => { window.GWUnassignedInbox && window.GWUnassignedInbox.close(); }")
                    await page_cur.wait_for_timeout(120)
                    controls["unassigned"] = "normal"
                    controls["unassigned_delay"] = 1.0

                    matrix[theme][str(width)] = {
                        "theme": theme, "width": width, "height": height,
                        "panelBg": geo.get("panelBg") if geo else None,
                        "panel": geo.get("panel") if geo else None,
                        "rows": st.get("rows") if st else None,
                        "dark": a_un.get("darkTotal"), "con": a_un.get("contrastTotal"),
                        "emptyContrast": empty_state.get("emptyRatio") if empty_state else None,
                        "emptyDark": a_empty.get("darkTotal"), "emptyCon": a_empty.get("contrastTotal"),
                        "errorText": err_state.get("statusText") if err_state else None,
                        "errorContrast": err_state.get("statusRatio") if err_state else None,
                        "errorDark": a_err.get("darkTotal"), "errorCon": a_err.get("contrastTotal"),
                        "loadingContrast": load_state.get("statusRatio") if load_state else None,
                        "loadingAriaBusy": load_state.get("panelAriaBusy") if load_state else None,
                        "loadingDark": a_load.get("darkTotal"), "loadingCon": a_load.get("contrastTotal"),
                    }
            summary["unassignedMatrix"] = matrix
            if matrix.get("light", {}).get("1440"):
                e = matrix["light"]["1440"]
                summary["unassignedLight"] = {"dark": e["dark"], "con": e["con"], "rows": e["rows"], "panelBg": e["panelBg"], "emptyContrast": e["emptyContrast"], "errorContrast": e["errorContrast"], "loadingContrast": e["loadingContrast"]}
            if matrix.get("dark", {}).get("1440"):
                e = matrix["dark"]["1440"]
                summary["unassignedDark"] = {"panelBg": e["panelBg"], "emptyContrast": e["emptyContrast"], "errorContrast": e["errorContrast"], "loadingContrast": e["loadingContrast"]}

            # 11) 未归属读取代际守卫：关闭/重开后的旧请求（失败/成功）不得污染新弹窗状态或共享 snapshot
            await page.set_viewport_size({"width": 1440, "height": 960})
            await boot(page, "light")
            await page.wait_for_timeout(300)
            controls["unassigned"] = "normal"
            controls["unassigned_race"] = []
            controls["held_unassigned"] = []
            unassigned_normal_body = client.get("/api/assets/unassigned?limit=500", headers=AUTH).content

            async def wait_held(count=1):
                for _ in range(100):
                    if len(controls.get("held_unassigned", [])) >= count:
                        return True
                    await asyncio.sleep(0.05)
                return False

            race = {}
            # 11.1 旧请求延迟失败 / 关闭后立即重开 / 新请求成功：旧失败不得覆盖新成功列表与空状态
            await page.evaluate("() => window.GWUnassignedInbox && window.GWUnassignedInbox.close()")
            await page.wait_for_timeout(100)
            controls["unassigned_race"] = ["hold_error", "normal"]
            controls["held_unassigned"] = []
            await page.evaluate("() => { window.__q783RaceA = window.GWUnassignedInbox.open(); }")
            held_a = await wait_held(1)
            if not held_a:
                failures.append({"tag": "unassigned_race_a/notHeld", "detail": True})
            await page.evaluate("() => window.GWUnassignedInbox.close()")
            second_a = await page.evaluate("() => window.GWUnassignedInbox.open()")
            rows_before_release = await wait_for(page, page, "() => !!document.querySelector('#unassignedInboxDialog .unassigned-inbox-row')", 5000)
            if controls["held_unassigned"]:
                held_route, held_kind = controls["held_unassigned"].pop(0)
                await held_route.fulfill(status=503, content_type="application/json", body=json.dumps({
                    "detail": {"code": "RACE_STALE_ERROR", "message": "旧请求延迟失败"},
                }))
            first_a = await page.evaluate("() => window.__q783RaceA")
            await page.wait_for_timeout(250)
            state_a = await page.evaluate(DIALOG_STATE_JS)
            race["staleFailureAfterSuccess"] = {"firstOutcome": first_a, "secondOutcome": second_a, "rowsReady": rows_before_release, "state": state_a}
            if first_a != "stale" or second_a != "open" or not rows_before_release or not state_a or state_a.get("rows", 0) < 3 or state_a.get("statusText") != "" or state_a.get("statusError") != "false" or state_a.get("panelAriaBusy") != "false":
                failures.append({"tag": "unassigned_race_a/staleFailurePolluted", "detail": race["staleFailureAfterSuccess"]})
            await page.evaluate("() => window.GWUnassignedInbox && window.GWUnassignedInbox.close()")
            await page.wait_for_timeout(120)

            # 11.2 反向：旧请求延迟成功 / 关闭后重新请求失败 / 旧成功不得清空新错误或覆盖共享 snapshot
            controls["unassigned"] = "empty"
            controls["unassigned_race"] = []
            await page.evaluate("() => window.GWUnassignedInbox.open()")
            empty_before_race = await wait_for(page, page, "() => { const e = document.querySelector('#unassignedInboxDialog .unassigned-inbox-empty'); return !!(e && e.getClientRects().length); }", 5000)
            snap_before_race = await page.evaluate("() => (window.GWUnassignedInbox?.snapshot?.assets || []).length")
            await page.evaluate("() => window.GWUnassignedInbox && window.GWUnassignedInbox.close()")
            await page.wait_for_timeout(100)
            controls["unassigned"] = "normal"
            controls["unassigned_race"] = ["hold_success", "error"]
            controls["held_unassigned"] = []
            await page.evaluate("() => { window.__q783RaceB = window.GWUnassignedInbox.open(); }")
            held_b = await wait_held(1)
            if not held_b:
                failures.append({"tag": "unassigned_race_b/notHeld", "detail": True})
            await page.evaluate("() => window.GWUnassignedInbox.close()")
            second_b = await page.evaluate("() => window.GWUnassignedInbox.open()")
            if controls["held_unassigned"]:
                held_route_b, held_kind_b = controls["held_unassigned"].pop(0)
                await held_route_b.fulfill(status=200, content_type="application/json", body=unassigned_normal_body)
            first_b = await page.evaluate("() => window.__q783RaceB")
            await page.wait_for_timeout(250)
            state_b = await page.evaluate(DIALOG_STATE_JS)
            snap_after_b = await page.evaluate("() => (window.GWUnassignedInbox?.snapshot?.assets || []).length")
            race["staleSuccessAfterFailure"] = {"firstOutcome": first_b, "secondOutcome": second_b, "emptyBefore": empty_before_race, "snapBefore": snap_before_race, "snapAfter": snap_after_b, "state": state_b}
            if first_b != "stale" or second_b != "error" or not empty_before_race or snap_before_race != 0 or snap_after_b != 0 or not state_b or state_b.get("rows") != 0 or "无法读取" not in state_b.get("statusText", "") or state_b.get("statusError") != "true" or state_b.get("panelAriaBusy") != "false":
                failures.append({"tag": "unassigned_race_b/staleSuccessPolluted", "detail": race["staleSuccessAfterFailure"]})
            await page.evaluate("() => window.GWUnassignedInbox && window.GWUnassignedInbox.close()")
            controls["unassigned_race"] = []
            controls["unassigned"] = "normal"
            summary["unassignedRace"] = race

            await ctx_light.close()
            await ctx_dark.close()
        finally:
            await browser.close()
    if failures:
        raise AssertionError("QIN-783 浏览器验收失败: " + json.dumps(failures, ensure_ascii=False)[:6000])
    return failures


def main():
    with TestClient(create_app()) as client:
        project_id, ids, meta = seed_assets(client)
        summary = {"ids": ids}
        asyncio.run(run_browser(client, ids, meta, project_id, summary))
    print("QIN783-BROWSER=" + json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
`.replace('__TINY_MP4_B64__', 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAARmbW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAA+gAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAA5F0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAA+gAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAKAAAABaAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAPoAAAEAAABAAAAAAMJbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAAMgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAACtG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAnRzdGJsAAAAwHN0c2QAAAAAAAAAAQAAALBhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAKAAWgBIAAAASAAAAAAAAAABFExhdmM2My4xLjEwMSBsaWJ4MjY0AAAAAAAAAAAAAAAAGP//AAAANmF2Y0MBZAAL/+EAGWdkAAus2UKN+TARAAADAAEAAAMAMg8UKZYBAAZo6+PLIsD9+PgAAAAAEHBhc3AAAAABAAAAAQAAABRidHJ0AAAAAAAAImAAAAAAAAAAGHN0dHMAAAAAAAAAAQAAABkAAAIAAAAAFHN0c3MAAAAAAAAAAQAAAAEAAADYY3R0cwAAAAAAAAAZAAAAAQAABAAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAABAAAKAAAAAAEAAAQAAAAAAQAAAAAAAAABAAACAAAAAAEAAAoAAAAAAQAABAAAAAABAAAAAAAAAAEAAAIAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAAcc3RzYwAAAAAAAAABAAAAAQAAABkAAAABAAAAeHN0c3oAAAAAAAAAAAAAABkAAALpAAAAEAAAAA0AAAAMAAAADAAAABYAAAAPAAAADAAAAAwAAAAWAAAADwAAAAwAAAAMAAAAFQAAAA8AAAAMAAAADAAAABUAAAAPAAAADAAAAAwAAAAVAAAADwAAAAwAAAAMAAAAFHN0Y28AAAAAAAAAAQAABJYAAABhdWR0YQAAAFltZXRhAAAAAAAAACFoZGxyAAAAAAAAAABtZGlyYXBwbAAAAAAAAAAAAAAAACxpbHN0AAAAJKl0b28AAAAcZGF0YQAAAAEAAAAATGF2ZjYzLjEuMTAxAAAACGZyZWUAAARUbWRhdAAAAq4GBf//qtxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjMgMDQ4MGNiMCAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0xIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDM6MHgxMTMgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTEgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz0zIGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MyBiX3B5cmFtaWQ9MiBiX2FkYXB0PTEgYl9iaWFzPTAgZGlyZWN0PTEgd2VpZ2h0Yj0xIG9wZW5fZ29wPTAgd2VpZ2h0cD0yIGtleWludD0yNTAga2V5aW50X21pbj0yNSBzY2VuZWN1dD00MCBpbnRyYV9yZWZyZXNoPTAgcmNfbG9va2FoZWFkPTQwIHJjPWNyZiBtYnRyZWU9MSBjcmY9MjMuMCBxY29tcD0wLjYwIHFwbWluPTAgcXBtYXg9NjkgcXBzdGVwPTQgaXBfcmF0aW89MS40MCBhcT0xOjEuMDAAgAAAADNliIQAO//+46v4FL0WRz3XSQgDtGNPzxSXbPITNxywVQ/PquVu8GW2S0vyAMgABeQf/5EAAAAMQZokbEO//qmWAOaAAAAACUGeQniF/wDzgQAAAAgBnmF0Qr8BUwAAAAgBnmNqQr8BUwAAABJBmmhJqEFomUwId//+qZYA5oEAAAALQZ6GRREsL/8A84EAAAAIAZ6ldEK/AVMAAAAIAZ6nakK/AVMAAAASQZqsSahBbJlMCHf//qmWAOaAAAAAC0GeykUVLC//APOBAAAACAGe6XRCvwFTAAAACAGe62pCvwFTAAAAEUGa8EmoQWyZTAhv//6nhAHHAAAAC0GfDkUVLC//APOBAAAACAGfLXRCvwFTAAAACAGfL2pCvwFTAAAAEUGbNEmoQWyZTAhn//6eEAbMAAAAC0GfUkUVLC//APOBAAAACAGfcXRCvwFTAAAACAGfc2pCvwFTAAAAEUGbeEmoQWyZTAhX//44QBoxAAAAC0GflkUVLC//APOAAAAACAGftXRCvwFTAAAACAGft2pCvwFT');

test('QIN-783 浏览器 AC1/AC2/AC4: 亮色全资产详情/双 tab 侧栏/ComfyUI 弹窗/审阅/治理/剧集弹窗/图片编辑器 + 未归属四宽双主题全状态', {timeout: 600_000, skip: BROWSER_SKIP}, async () => {
  const res = await runPythonSuite(PY_SCRIPT, 560_000);
  assert.equal(res.code, 0, `QIN-783 浏览器测试失败（exit=${res.code}）:\nstdout尾部:\n${res.stdout.slice(-8000)}\nstderr尾部:\n${res.stderr.slice(-3000)}`);
  const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('QIN783-BROWSER='));
  assert.ok(line, `缺少 QIN783-BROWSER 证据行:\n${res.stdout.slice(-2000)}`);
  const summary = JSON.parse(line.slice('QIN783-BROWSER='.length));
  for (const label of ['image', 'comfy', 'video', 'audio', 'text', 'model', 'json', 'lut']) {
    const info = summary.viewers?.[label];
    assert.ok(info, `缺少 ${label} 查看器审计证据`);
    assert.equal(info.dark, 0, `${label} 查看器仍有暗块`);
    assert.equal(info.con, 0, `${label} 查看器仍有低对比`);
  }
  assert.equal(summary.views?.overview?.dark, 0, '亮色总览仍有暗块');
  assert.equal(summary.views?.overview?.con, 0, '亮色总览仍有低对比');
  assert.equal(summary.views?.promptDetail?.dark, 0, '提示词详情仍有暗块');
  assert.equal(summary.views?.promptDetail?.con, 0, '提示词详情仍有低对比');
  assert.equal(summary.views?.workflowEmpty?.dark, 0, '工作流空态仍有暗块');
  assert.equal(summary.views?.workflowEmpty?.con, 0, '工作流空态仍有低对比');
  assert.equal(summary.views?.registry?.selectedDark, 0, '资产卡片选中态仍有暗块');
  assert.equal(summary.views?.registry?.selectedCon, 0, '资产卡片选中态仍有低对比');
  for (const [label, info] of Object.entries(summary.comfyDialogs || {})) {
    assert.equal(info.dark, 0, `ComfyUI ${label} 弹窗仍有暗块`);
    assert.equal(info.con, 0, `ComfyUI ${label} 弹窗仍有低对比`);
  }
  assert.deepEqual(Object.keys(summary.comfyDialogs || {}).sort(), ['工作流', '提示词'], 'ComfyUI 提示词/工作流弹窗必须都验证');
  assert.equal(summary.imageEditor?.dark, 0, '图片编辑器仍有暗块');
  assert.equal(summary.imageEditor?.con, 0, '图片编辑器仍有低对比');
  assert.equal(summary.review?.dark, 0, '审阅批注浮层仍有暗块');
  assert.equal(summary.review?.con, 0, '审阅批注浮层仍有低对比');
  assert.equal(summary.governance?.dark, 0, '治理建议抽屉仍有暗块');
  assert.equal(summary.governance?.con, 0, '治理建议抽屉仍有低对比');
  assert.equal(summary.episodeDialog?.dark, 0, '剧集资产详情弹窗仍有暗块');
  assert.equal(summary.episodeDialog?.con, 0, '剧集资产详情弹窗仍有低对比');
  for (const [theme, byWidth] of Object.entries(summary.unassignedMatrix || {})) {
    for (const width of ['724', '900', '1440', '1920']) {
      const entry = byWidth?.[width];
      assert.ok(entry, `缺少未归属弹窗 ${theme}/${width} 证据`);
      assert.equal(entry.con, 0, `未归属弹窗 ${theme}/${width} 仍有低对比`);
      if (theme === 'light') {
        assert.equal(entry.dark, 0, `未归属弹窗 ${theme}/${width} 仍有暗块`);
        assert.equal(entry.emptyDark, 0, `未归属真实空态 ${theme}/${width} 仍有暗块`);
        assert.equal(entry.errorDark, 0, `未归属错误态 ${theme}/${width} 仍有暗块`);
        assert.equal(entry.loadingDark, 0, `未归属加载态 ${theme}/${width} 仍有暗块`);
      }
      assert.ok(entry.rows >= 3, `未归属弹窗 ${theme}/${width} 真实行数不足`);
      assert.ok(entry.emptyContrast >= 4.5, `未归属真实空态 ${theme}/${width} 对比度不足`);
      assert.ok(entry.errorContrast >= 4.5, `未归属错误态 ${theme}/${width} 对比度不足`);
      assert.ok(entry.loadingContrast >= 4.5, `未归属加载态 ${theme}/${width} 对比度不足`);
      assert.equal(entry.loadingAriaBusy, 'true', `未归属加载态 ${theme}/${width} 缺少 aria-busy`);
      assert.ok(entry.emptyCon === 0 && entry.errorCon === 0 && entry.loadingCon === 0, `未归属 ${theme}/${width} 空/错误/加载态存在低对比`);
    }
  }
  assert.ok(summary.unassignedLight?.emptyContrast >= 4.5, '未归属空态亮色对比度不足');
  assert.ok(summary.unassignedDark?.emptyContrast >= 4.5, '未归属空态暗色对比度不足');
  const raceA = summary.unassignedRace?.staleFailureAfterSuccess;
  assert.ok(raceA, '缺少未归属旧请求延迟失败竞态证据');
  assert.equal(raceA.firstOutcome, 'stale', '旧请求延迟失败应被代际守卫判定为过期');
  assert.equal(raceA.secondOutcome, 'open', '关闭后立即重开的新请求应成功');
  assert.ok(raceA.rowsReady, '新请求成功后应渲染真实行');
  assert.ok(raceA.state?.rows >= 3 && raceA.state?.statusText === '' && raceA.state?.statusError === 'false', '旧延迟失败不得覆盖新成功列表或状态');
  const raceB = summary.unassignedRace?.staleSuccessAfterFailure;
  assert.ok(raceB, '缺少未归属旧请求延迟成功竞态证据');
  assert.equal(raceB.firstOutcome, 'stale', '旧请求延迟成功应被代际守卫判定为过期');
  assert.equal(raceB.secondOutcome, 'error', '关闭后重开的新请求应报告错误态');
  assert.equal(raceB.snapAfter, 0, '旧延迟成功不得覆盖共享 snapshot');
  assert.ok(raceB.state?.rows === 0 && raceB.state?.statusError === 'true' && (raceB.state?.statusText || '').includes('无法读取'), '旧延迟成功不得清空新错误态');
});