import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync, spawn} from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepo = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');
const TOKEN_VAR = 'tests/frontend/qin-783-asset-detail-light-theme.test.mjs';

function extractBlock(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `缺少起始标记 ${startMarker}`);
  const end = text.indexOf(endMarker, start);
  assert.ok(end > start, `缺少结束标记 ${endMarker}`);
  return text.slice(start + startMarker.length, end);
}

test('QIN-783 静态门禁: 详情查看器与图片编辑器亮色块全带主题前缀且零裸 hex / signal-flow', () => {
  const css = readRepo('web/css/pages/asset-vault.css');
  const block = extractBlock(css, '/* QIN-783 GW-UI-THM-01 start */', '/* QIN-783 GW-UI-THM-01 end */');
  assert.ok(block.length > 4000, 'QIN-783 亮色块不应为空或过短');
  assert.ok(!block.includes('signal-flow'), 'QIN-783 亮色块禁止使用 signal-flow');
  assert.equal((block.match(/(?<![0-9a-fA-F])#[0-9a-fA-F]{6}\b/g) || []).length, 0, 'QIN-783 亮色块禁止裸 6 位 hex');
  const selectors = block.split('{').slice(0, -1).map((seg) => seg.slice(seg.lastIndexOf('}') + 1).trim()).filter(Boolean);
  for (const sel of selectors) {
    assert.ok(sel.includes('html[data-theme="light"]'), `QIN-783 选择器必须限定亮色主题，防止暗色回退：${sel.slice(0, 120)}`);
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
    assert.ok(block.includes(required), `QIN-783 亮色块缺少关键选择器 ${required}`);
  }
});

test('QIN-783 静态门禁: 未归属弹窗遮罩/面板分离、布局类与原生 select 基线保持', () => {
  const js = readRepo('web/js/controllers/assets-controller.js');
  const lines = js.split(/\r?\n/);
  const baseline = lines[189] || '';
  assert.equal(baseline.indexOf('<select data-move-project'), 8, 'assets-controller.js 第 190 行第 9 列必须仍是冻结基线 <select data-move-project');
  assert.ok(baseline.includes('style="width:152px;"'), '未归属行内原生 select 必须保留内联 width:152px 供 GWNativeSelect 桥接');
  assert.ok(js.includes("dialog.className = 'unassigned-inbox-scrim'"), '未归属根节点必须是独立遮罩类，不得再挂 role="dialog" 被全局 dialog 规则刷白');
  assert.ok(!/dialog\.setAttribute\(['"]role['"]\s*,\s*['"]dialog['"]\)/.test(js), '未归属遮罩根节点不得直接设置 role="dialog"');
  assert.ok(js.includes('class="unassigned-inbox-panel" role="dialog" aria-modal="true" aria-labelledby="unassignedInboxTitle"'), '内层浮动面板必须持有 dialog 语义');
  assert.ok(js.includes('unassigned-inbox-row-main') && js.includes('unassigned-inbox-name') && js.includes('unassigned-inbox-origin'), '行结构与来源标签类必须存在');
  assert.ok(!js.includes('bg-[#0b0d12]') && !js.includes('text-slate-400'), '未归属列表不得回退硬编码暗色/低对比工具类');

  const html = readRepo('web/pages/assets.html');
  const style = extractBlock(html, '<!-- QIN-783 UNASSIGNED INBOX START -->', '<!-- QIN-783 UNASSIGNED INBOX END -->');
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
from urllib.parse import urlsplit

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
        "video": upload("drum_loop.mp4", base64.b64decode(TINY_MP4_B64), "排练片段_01.mp4", "video"),
        "audio": upload("ambient.wav", wav_bytes(), "鼓组_环境声.wav", "audio"),
        "text": upload("提示词正文.txt", "一位女鼓手在暖色舞台灯光下演奏，胶片颗粒，35mm。".encode("utf-8"), "女鼓手舞台提示词.txt", "document"),
        "json": upload("workflow_export.json", json.dumps({"nodes": [], "links": []}).encode(), "排练工作流.json", "document"),
        "lut": upload("预设.cube", b'TITLE "Warm"\nLUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n', "暖色调.cube", "lut"),
    }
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
    return project_id, ids


def make_proxy(client):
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
          const fgComp = fgRaw[3] < 1 ? mixOver(fgRaw, effBg) : fgRaw;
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


def clean_audit(a, tag, failures, require_root=None):
    if a.get("auditError"):
        failures.append({"tag": tag + "/auditError", "detail": a["auditError"]})
        return
    if require_root and require_root not in str(a.get("root", "")):
        failures.append({"tag": tag + "/rootMismatch", "detail": a.get("root")})
    if a.get("darkTotal") != 0:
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
  const r = (el) => el ? (() => { const b = el.getBoundingClientRect(); return {w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.x), right: Math.round(b.right)}; })() : null;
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


EMPTY_JS = r"""(() => {
  const list = document.querySelector('#unassignedInboxDialog [data-unassigned-list]');
  list.innerHTML = '<li class="unassigned-inbox-empty">没有未归属资产</li>';
  const empty = list.querySelector('.unassigned-inbox-empty');
  const panel = document.querySelector('#unassignedInboxDialog .unassigned-inbox-panel');
  const cs = getComputedStyle(empty);
  const pcs = getComputedStyle(panel);
  const parse = (s) => { const m = String(s || '').match(/[\d.]+/g) || []; return m.slice(0, 3).map(Number); };
  const lum = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const a = lum(parse(cs.color)), b = lum(parse(pcs.backgroundColor));
  return { color: cs.color, bg: pcs.backgroundColor, ratio: Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(2)) };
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


def check_dialog_geo(g, theme, tag, failures):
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
    if g.get("rows", 0) < 1:
        failures.append({"tag": tag + "/noRows", "detail": g.get("rows")})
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


async def run_browser(client, ids, summary):
    failures = []
    async with async_playwright() as pw:
        browser = await launch_chrome(pw)
        try:
            proxy = make_proxy(client)
            ctx = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx.route("**/*", proxy)
            await ctx.add_init_script(THEME_INIT + '("light");')
            page = await ctx.new_page()

            # 1) 总览 + 项目页签选中态（iframe body 审计）
            frame = await boot(page)
            a_overview = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_overview, "overview", failures)

            await frame.evaluate("() => document.querySelector('[data-tab=\"projects\"]').click()")
            await frame.evaluate("() => new Promise(r => setTimeout(r, 800))")
            await wait_cards(frame, 4)
            await frame.evaluate("""(id) => {
              const c = document.querySelector('[data-registry-card="' + id + '"]');
              if (c) c.click();
            }""", ids["video"])
            await frame.evaluate("() => new Promise(r => setTimeout(r, 700))")
            a_selected = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_selected, "projects_selected", failures)

            # 2) 图片 / 视频 / 音频 / 文本详情查看器（html 直属 portal，rootSelector 审计）
            for label in ("image", "video", "audio", "text"):
                frame = await boot(page)
                ok = await open_viewer(frame, ids[label], failures, label)
                if not ok:
                    continue
                a = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                clean_audit(a, label + "_viewer", failures, require_root="asset-detail-viewer")
                summary.setdefault("viewers", {})[label] = {"dark": a.get("darkTotal"), "con": a.get("contrastTotal"), "root": a.get("root")}

            # 3) 图片查看器：素材库侧栏 + 编辑图片 portal
            frame = await boot(page)
            ok = await open_viewer(frame, ids["image"], failures, "image_library")
            if ok:
                await frame.evaluate("""() => {
                  const bs = [...document.querySelectorAll('.asset-detail-media-sidebar-tabs button')];
                  const b = bs.find(x => (x.textContent || '').includes('素材库'));
                  if (b) b.click();
                }""")
                await frame.evaluate("() => new Promise(r => setTimeout(r, 1000))")
                a_lib = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                clean_audit(a_lib, "image_library_sidebar", failures, require_root="asset-detail-viewer")
                await frame.evaluate("""() => {
                  const b = document.querySelector('[data-detail-media-context-action="edit-image"]');
                  if (b) b.click();
                }""")
                editor_ready = False
                for _ in range(25):
                    await frame.evaluate("() => new Promise(r => setTimeout(r, 200))")
                    if await frame.evaluate("() => !!document.querySelector('.asset-image-editor')"):
                        editor_ready = True
                        break
                if not editor_ready:
                    failures.append({"tag": "image_editor/missing", "detail": True})
                else:
                    await frame.evaluate("() => new Promise(r => setTimeout(r, 1200))")
                    a_ed = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-image-editor"})
                    clean_audit(a_ed, "image_editor", failures, require_root="asset-image-editor")
                    a_ed_all = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_ed_all, "image_editor_portal", failures, require_root="asset-detail-viewer")
                    summary["imageEditor"] = {"dark": a_ed.get("darkTotal"), "con": a_ed.get("contrastTotal"), "root": a_ed.get("root")}

            # 4) LUT 页签卡片 + 选中 + LUT 详情查看器
            frame = await boot(page)
            await frame.evaluate("() => document.querySelector('[data-tab=\"lut\"]').click()")
            await frame.evaluate("() => new Promise(r => setTimeout(r, 900))")
            await wait_cards(frame, 1)
            a_lut_tab = await frame.evaluate(AUDIT_JS, {})
            clean_audit(a_lut_tab, "lut_tab", failures)
            lut_ids = await frame.evaluate("() => [...document.querySelectorAll('[data-registry-card]')].map(c => c.dataset.registryCard).slice(0, 3)")
            if lut_ids:
                await frame.evaluate("""(id) => { const c = document.querySelector('[data-registry-card="' + id + '"]'); if (c) c.click(); }""", lut_ids[0])
                await frame.evaluate("() => new Promise(r => setTimeout(r, 700))")
                a_lut_sel = await frame.evaluate(AUDIT_JS, {})
                clean_audit(a_lut_sel, "lut_selected", failures)
                target_lut = lut_ids[1] if len(lut_ids) > 1 else lut_ids[0]
                clicked = await frame.evaluate("""(id) => { const c = document.querySelector('[data-registry-card="' + id + '"]'); if (!c) return false; c.click(); return true; }""", target_lut)
                await frame.evaluate("() => new Promise(r => setTimeout(r, 500))")
                await frame.evaluate("""(id) => { const c = document.querySelector('[data-registry-card="' + id + '"]'); if (!c) return; c.focus(); c.dispatchEvent(new KeyboardEvent('keydown', {key: ' ', code: 'Space', bubbles: true, cancelable: true})); }""", target_lut)
                opened_lut = False
                for _ in range(20):
                    await frame.evaluate("() => new Promise(r => setTimeout(r, 200))")
                    if await frame.evaluate("() => !!document.querySelector('.asset-detail-viewer')"):
                        opened_lut = True
                        break
                if not opened_lut:
                    failures.append({"tag": "lut_viewer/notOpened", "detail": clicked})
                else:
                    a_lut = await frame.evaluate(AUDIT_JS, {"rootSelector": ".asset-detail-viewer"})
                    clean_audit(a_lut, "lut_viewer", failures, require_root="asset-detail-viewer")
                    summary["viewers"] = summary.get("viewers", {}) | {"lut": {"dark": a_lut.get("darkTotal"), "con": a_lut.get("contrastTotal"), "root": a_lut.get("root")}}
            else:
                failures.append({"tag": "lut_tab/noCards", "detail": True})

            # 5) 未归属弹窗亮色（shell 文档：#unassignedInboxDialog）
            frame = await boot(page)
            await page.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.open()")
            for _ in range(25):
                await page.wait_for_timeout(200)
                if await page.evaluate("() => !!document.querySelector('#unassignedInboxDialog .unassigned-inbox-row')"):
                    break
            a_un = await audit_dialog(page)
            clean_audit(a_un, "unassigned_light", failures, require_root="unassignedInboxDialog")
            geo_light = await page.evaluate(DIALOG_GEO_JS)
            check_dialog_geo(geo_light, "light", "unassigned_light", failures)
            empty_light = await page.evaluate(EMPTY_JS)
            if empty_light.get("ratio", 0) < 4.5:
                failures.append({"tag": "unassigned_light/emptyContrast", "detail": empty_light})
            summary["unassignedLight"] = {"dark": a_un.get("darkTotal"), "con": a_un.get("contrastTotal"), "rows": geo_light.get("rows") if geo_light else None, "panelBg": geo_light.get("panelBg") if geo_light else None, "emptyContrast": empty_light.get("ratio")}
            await page.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.close()")

            # 6) 724 窄屏亮色未归属弹窗
            await page.set_viewport_size({"width": 724, "height": 900})
            frame = await boot(page)
            await page.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.open()")
            for _ in range(25):
                await page.wait_for_timeout(200)
                if await page.evaluate("() => !!document.querySelector('#unassignedInboxDialog .unassigned-inbox-row')"):
                    break
            geo_narrow = await page.evaluate(DIALOG_GEO_JS)
            check_dialog_geo(geo_narrow, "light", "unassigned_light_724", failures)
            if geo_narrow:
                panel = geo_narrow.get("panel") or {}
                if panel.get("x", 0) < 0 or panel.get("right", 9999) > 725:
                    failures.append({"tag": "unassigned_light_724/panelBounds", "detail": panel})
            a_narrow = await audit_dialog(page)
            clean_audit(a_narrow, "unassigned_light_724", failures, require_root="unassignedInboxDialog")
            await page.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.close()")
            await ctx.close()

            # 7) 暗色主题冒烟：未归属弹窗与详情查看器不因亮色规则回退
            ctx_dark = await browser.new_context(viewport={"width": 1440, "height": 960}, service_workers="block")
            await ctx_dark.route("**/*", proxy)
            await ctx_dark.add_init_script(THEME_INIT + '("dark");')
            page_d = await ctx_dark.new_page()
            frame_d = await boot(page_d, "dark")
            await page_d.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.open()")
            for _ in range(25):
                await page_d.wait_for_timeout(200)
                if await page_d.evaluate("() => !!document.querySelector('#unassignedInboxDialog .unassigned-inbox-row')"):
                    break
            geo_dark = await page_d.evaluate(DIALOG_GEO_JS)
            check_dialog_geo(geo_dark, "dark", "unassigned_dark", failures)
            empty_dark = await page_d.evaluate(EMPTY_JS)
            if empty_dark.get("ratio", 0) < 4.5:
                failures.append({"tag": "unassigned_dark/emptyContrast", "detail": empty_dark})
            await page_d.evaluate("window.GWUnassignedInbox && window.GWUnassignedInbox.close()")
            summary["unassignedDark"] = {"panelBg": geo_dark.get("panelBg") if geo_dark else None, "emptyContrast": empty_dark.get("ratio")}

            ok = await open_viewer(frame_d, ids["image"], failures, "dark_image")
            if ok:
                dark_probe = await frame_d.evaluate("""() => {
                  const stage = document.querySelector('.asset-detail-viewer .asset-detail-stage');
                  const cs = stage ? getComputedStyle(stage) : null;
                  return {stageBg: cs?.backgroundColor || null};
                }""")
                summary["darkImageStage"] = dark_probe
                rgb = parse_rgb(dark_probe.get("stageBg"))
                if lum(rgb) >= 0.15:
                    failures.append({"tag": "dark_image/stageNotDark", "detail": dark_probe})
            await ctx_dark.close()
        finally:
            await browser.close()
    if failures:
        raise AssertionError("QIN-783 浏览器验收失败: " + json.dumps(failures, ensure_ascii=False)[:4000])
    return failures


def main():
    with TestClient(create_app()) as client:
        project_id, ids = seed_assets(client)
        summary = {"ids": ids}
        asyncio.run(run_browser(client, ids, summary))
    print("QIN783-BROWSER=" + json.dumps(summary, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
`.replace('__TINY_MP4_B64__', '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');

test('QIN-783 浏览器 AC1/AC2/AC4: 亮色总览/选中/图片·视频·音频·文本·LUT 详情/素材库侧栏/图片编辑器/未归属弹窗亮暗与 724 窄屏', {timeout: 420_000, skip: BROWSER_SKIP}, async () => {
  const res = await runPythonSuite(PY_SCRIPT, 400_000);
  assert.equal(res.code, 0, `QIN-783 浏览器测试失败（exit=${res.code}）:\nstdout尾部:\n${res.stdout.slice(-5000)}\nstderr尾部:\n${res.stderr.slice(-3000)}`);
  const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('QIN783-BROWSER='));
  assert.ok(line, `缺少 QIN783-BROWSER 证据行:\n${res.stdout.slice(-2000)}`);
  const summary = JSON.parse(line.slice('QIN783-BROWSER='.length));
  for (const [label, info] of Object.entries(summary.viewers || {})) {
    assert.equal(info.dark, 0, `${label} 查看器仍有暗块`);
    assert.equal(info.con, 0, `${label} 查看器仍有低对比`);
  }
  assert.equal(summary.imageEditor?.dark, 0, '图片编辑器仍有暗块');
  assert.equal(summary.imageEditor?.con, 0, '图片编辑器仍有低对比');
  assert.equal(summary.unassignedLight?.dark, 0, '未归属弹窗亮色仍有暗块');
  assert.equal(summary.unassignedLight?.con, 0, '未归属弹窗亮色仍有低对比');
  assert.ok(summary.unassignedLight?.emptyContrast >= 4.5, '未归属空态亮色对比度不足');
  assert.ok(summary.unassignedDark?.emptyContrast >= 4.5, '未归属空态暗色对比度不足');
});