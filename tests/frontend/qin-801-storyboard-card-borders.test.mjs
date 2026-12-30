import { readCssAggregate } from './css-aggregate.mjs';
// QIN-801 (Issue #1156): 修复分镜设计卡片白色亮边与设置页侧栏竖向白线回归测试
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawn, spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepo = (rel) => String(rel).endsWith('.css') ? readCssAggregate(path.join(ROOT, rel)) : readFileSync(path.join(ROOT, rel), 'utf8');
const SELF_PATH = 'tests/frontend/qin-801-storyboard-card-borders.test.mjs';

test('QIN-801 静态门禁: episode-pipeline.js 零 border-outline 残留且双主题边框收敛至设计系统 token', () => {
  const js = readRepo('web/js/modules/episode-pipeline.js');
  assert.doesNotMatch(js, /\bborder-outline\b/, 'episode-pipeline.js 不得残留未定义的 border-outline 类名');
  assert.ok(js.includes('storyboard-surface-card'), 'S4 分镜主容器应挂载 storyboard-surface-card 语义类');
  assert.ok(js.includes('storyboard-outline-card'), 'S4 分镜大纲子卡应挂载 storyboard-outline-card 语义类');

  const css = readRepo('web/css/pages/episode-pipeline.css');
  const start = css.indexOf('#stage-storyboard .storyboard-surface-card,');
  assert.ok(start >= 0, 'episode-pipeline.css 必须包含分镜卡片边框 token 收敛规则');
  const block = css.slice(start).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(block, /#stage-storyboard \.storyboard-surface-card[\s\S]*?var\(--episode-line,\s*var\(--gw-border\)\)/);
  assert.match(block, /html\[data-theme="light"\] #stage-storyboard \.storyboard-surface-card/);
  assert.equal((block.match(/#[0-9a-fA-F]{3,6}\b/g) || []).length, 0, '分镜边框样式块严禁新增裸 #hex 色值');

  const wsCss = readRepo('web/css/base/workspace-pages.css');
  assert.match(
    wsCss,
    /\.gw-side-bus-unified \.settings-index\s*\{\s*border-right:\s*0;\s*border-bottom:\s*0;\s*\}/,
    'workspace-pages.css 必须移除 .gw-side-bus-unified .settings-index 的多余内右/内底边框',
  );
  const settingsCss = readRepo('web/css/pages/settings-workbench.css');
  assert.match(
    settingsCss,
    /\.gw-side-bus-unified \.settings-index\s*\{\s*border-right:\s*0;\s*border-bottom:\s*0;\s*\}/,
    'settings-workbench.css 必须同步约束 .gw-side-bus-unified .settings-index 无内边框线',
  );
});

test('QIN-801 自包含守护: node-files.txt 登记唯一且不含本地绝对路径', () => {
  const manifest = readRepo('tests/frontend/node-files.txt').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  assert.equal(manifest.filter((x) => x === SELF_PATH).length, 1, `${SELF_PATH} 必须在 node-files.txt 中登记且仅一次`);
  const selfSrc = readRepo(SELF_PATH);
  assert.ok(!/[A-Za-z]:\\\\/.test(selfSrc), '入库测试不得硬编码本地盘符路径');
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const PREFLIGHT_PY = String.raw`import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'uvicorn', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少浏览器计算样式验收运行时依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((p for p in candidates if os.path.isfile(p)), None)
if not chrome:
    from pathlib import Path
    if not ((Path.home() / 'AppData' / 'Local' / 'ms-playwright').is_dir() or (Path.home() / '.cache' / 'ms-playwright').is_dir()):
        raise SystemExit('未找到系统 Chrome 或 Playwright Chromium 缓存')`;

function makeBrowserSkip() {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', PREFLIGHT_PY], {cwd: ROOT, encoding: 'utf8', timeout: 60_000});
  if (pre.status !== 0) {
    return `当前运行环境未提供 Playwright/Chromium 运行时，跳过真实浏览器计算样式验收：${(pre.stderr || pre.stdout || '').trim()}`;
  }
  return false;
}

const PY_BROWSER_AUDIT = String.raw`
import json, os, socket, sys, tempfile, threading, time
from pathlib import Path
import uvicorn
from playwright.sync_api import sync_playwright

REPO = Path.cwd()
sys.path.insert(0, str(REPO))
TMP_ROOT = Path(tempfile.mkdtemp(prefix="gw_qin801_test_"))
os.environ.update({
    "GW_RUNTIME_MODE": "test",
    "GW_AUTH_MODE": "local",
    "GW_DATA_DIR": str(TMP_ROOT / "data"),
    "GW_LOCAL_AUTH_DB": str(TMP_ROOT / "data" / "auth" / "auth.sqlite3"),
    "GW_VIDEO_DATA_DIR": str(TMP_ROOT / "video"),
    "GW_DISABLE_AGENT_INTEGRATION": "1",
    "GW_TEST_ALLOW_CSP_UNSAFE_EVAL": "1",
})

from gw.api.app import create_app
app = create_app()

sock = socket.socket()
sock.bind(("127.0.0.1", 0))
port = sock.getsockname()[1]
sock.close()

config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
server = uvicorn.Server(config)
t = threading.Thread(target=server.run, daemon=True)
t.start()
for _ in range(120):
    if server.started:
        break
    time.sleep(0.05)

sb_json = json.dumps({
    "outline": {
        "coreConflict": "主角发现时间线被篡改，必须在黎明前找回原始底片。",
        "protagonistMotivation": "查明搭档失踪真相。",
        "informationGain": "反派与制片厂档案室存在隐秘通道。",
        "fiveActs": ["雨夜入场", "发现胶片异常", "档案室对峙", "底片争夺", "黎明反转"],
        "sceneQuality": "高反差冷暖光影，手持推进镜头。",
    },
    "shots": [
        {"id": "SC01_SH001", "shotType": "A", "duration": 8, "title": "铁门推开", "camera": "低机位仰拍", "scene": "中景", "movement": "缓慢推进", "transition": "硬切", "content": "雨水滴落。"},
    ],
    "review": {
        "status": "revise",
        "score": 78,
        "at": "2026-12-26T12:00:00Z",
        "summary": "节奏紧凑。",
        "dimensions": [{"key": "narrative", "score": 85, "comment": "清晰"}],
        "problems": ["轴线需补反打"],
        "suggestions": ["补充2秒过渡"],
        "priority": ["优先修复轴线"],
    },
}, ensure_ascii=False)

mock_pipeline = {
    "pipeline_id": "ep-0001",
    "project_id": "proj-0001",
    "title": "第一集",
    "seed": "暴雨夜剧场",
    "prompt_library_id": "episode",
    "version": 1,
    "stages": [
        {"stage": "script", "status": "done", "version": 1, "content": "# 第一场", "output": {"text": "# 第一场"}},
        {"stage": "assets", "status": "done", "version": 1, "content": "[]", "output": {}},
        {"stage": "video", "status": "draft", "version": 1, "content": sb_json, "output": {"storyboard": json.loads(sb_json)}},
        {"stage": "audio_compose", "status": "pending", "version": 1, "content": "", "output": {}},
    ],
}

def fulfill_json(route, data):
    route.fulfill(status=200, content_type="application/json", body=json.dumps(data, ensure_ascii=False))

report = {"s4": {}, "settings": {}, "index": {}}
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        for theme in ("dark", "light"):
            ctx = browser.new_context(viewport={"width": 1440, "height": 900})
            page = ctx.new_page()
            page.add_init_script(f"localStorage.setItem('studio_theme', '{theme}'); localStorage.setItem('canvas_theme', '{theme}'); localStorage.setItem('theme', '{theme}');")
            page.route("**/api/asset-auth/status**", lambda r: fulfill_json(r, {"auth_mode": "local", "oidc_ready": False, "authenticated": True, "login_available": False, "logout_available": False, "user": {"user_id": "qin801-audit", "role": "admin"}}))
            page.route("**/api/asset-registry/projects**", lambda r: fulfill_json(r, {"projects": [{"project_id": "proj-0001", "name": "测试项目"}]}))
            page.route("**/api/projects/proj-0001**", lambda r: fulfill_json(r, {"project_id": "proj-0001", "name": "测试项目"}))
            page.route("**/api/episode-pipelines**", lambda r: fulfill_json(r, {"pipeline": mock_pipeline} if "/ep-0001" in r.request.url else {"pipelines": [mock_pipeline]}))
            page.route("**/api/prompt-libraries**", lambda r: fulfill_json(r, {"libraries": [{"id": "episode", "name": "系统剧集提示词库", "items": []}]}))
            page.route("**/api/providers**", lambda r: fulfill_json(r, {"providers": []}))

            page.goto(f"http://127.0.0.1:{port}/static/embeds/episode-pipeline.html?embedded=1&project_id=proj-0001&pipeline_id=ep-0001&step=video&stage=S4", wait_until="networkidle")
            page.wait_for_selector("#stage-storyboard", timeout=15000)

            for width in (724, 900, 1440, 1920):
                page.set_viewport_size({"width": width, "height": 900})
                for step in (1, 2, 3):
                    btn = page.locator(f'[data-storyboard-substep="{step}"]').first
                    if btn.count():
                        btn.click()
                        page.wait_for_timeout(80)
                    res = page.evaluate("""() => {
                        const root = document.querySelector('#stage-storyboard');
                        const bad = [];
                        for (const el of root.querySelectorAll('*')) {
                            const cs = getComputedStyle(el);
                            for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
                                const w = parseFloat(cs['border' + side + 'Width']) || 0;
                                const c = cs['border' + side + 'Color'];
                                if (w > 0 && (c === 'rgb(229, 231, 235)' || c === 'rgb(255, 255, 255)')) {
                                    bad.push({tag: el.tagName, side, c});
                                    break;
                                }
                            }
                        }
                        const surf = root.querySelector('.storyboard-surface-card');
                        const outl = root.querySelector('.storyboard-outline-card');
                        return {
                            badCount: bad.length,
                            surfaceBorder: surf ? getComputedStyle(surf).borderTopColor : null,
                            outlineBorder: outl ? getComputedStyle(outl).borderTopColor : null,
                            overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                        };
                    }""")
                    assert res["badCount"] == 0, f"S4 {theme} {width} step={step} 仍有白边: {res}"
                    assert res["overflowX"] <= 2, f"S4 {theme} {width} step={step} 水平溢出: {res['overflowX']}"
                    assert res["surfaceBorder"] and res["surfaceBorder"] != "rgb(229, 231, 235)"
                    if step == 1:
                        report["s4"][f"{theme}_{width}"] = res

            page.set_viewport_size({"width": 1440, "height": 900})
            page.locator('[data-storyboard-substep="1"]').first.click()
            page.wait_for_timeout(80)
            card = page.locator('.storyboard-outline-card').first
            before_hover = card.evaluate("el => getComputedStyle(el).borderTopColor")
            card.hover()
            page.wait_for_timeout(150)
            after_hover = card.evaluate("el => getComputedStyle(el).borderTopColor")
            assert after_hover != before_hover and after_hover != "rgb(229, 231, 235)", f"{theme} hover 未过渡: {before_hover} -> {after_hover}"
            report["s4"][f"{theme}_hover"] = after_hover

            for width in (724, 900, 1440, 1920):
                page.set_viewport_size({"width": width, "height": 900})
                page.goto(f"http://127.0.0.1:{port}/static/pages/settings.html", wait_until="networkidle")
                page.wait_for_selector(".gw-side-bus-unified .settings-index", timeout=10000)
                s_info = page.evaluate("""() => {
                    const el = document.querySelector('.gw-side-bus-unified .settings-index');
                    const cs = getComputedStyle(el);
                    return {brw: cs.borderRightWidth, bbw: cs.borderBottomWidth, overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth};
                }""")
                assert s_info["brw"] == "0px", f"settings.html {theme} {width} 仍有右侧白线: {s_info}"
                assert s_info["bbw"] == "0px", f"settings.html {theme} {width} 仍有底部白线: {s_info}"
                report["settings"][f"{theme}_{width}"] = s_info

            idx_page = ctx.new_page()
            idx_page.add_init_script(f"localStorage.setItem('studio_theme', '{theme}'); localStorage.setItem('canvas_theme', '{theme}'); localStorage.setItem('theme', '{theme}');")
            idx_page.set_viewport_size({"width": 1440, "height": 900})
            idx_page.goto(f"http://127.0.0.1:{port}/static/pages/index.html?view=settings", wait_until="networkidle")
            idx_page.locator("#workbenchMainSettings .settings-index").wait_for(state="visible", timeout=10000)
            for width in (724, 900, 1440, 1920):
                idx_page.set_viewport_size({"width": width, "height": 900})
                idx_page.wait_for_timeout(80)
                idx_info = idx_page.evaluate("""() => {
                    const el = document.querySelector('#workbenchMainSettings .settings-index');
                    if (!el) return null;
                    const cs = getComputedStyle(el);
                    const rect = el.getBoundingClientRect();
                    return {
                        visible: rect.width > 0 && rect.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden',
                        brw: cs.borderRightWidth,
                        bbw: cs.borderBottomWidth,
                        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                    };
                }""")
                assert idx_info and idx_info["visible"], f"index.html {theme} {width} 内嵌设置侧栏不可见: {idx_info}"
                assert idx_info["brw"] == "0px", f"index.html {theme} {width} 内嵌设置侧栏仍有右侧白线: {idx_info}"
                assert idx_info["bbw"] == "0px", f"index.html {theme} {width} 内嵌设置侧栏仍有底部白线: {idx_info}"
                assert idx_info["overflowX"] <= 2, f"index.html {theme} {width} 内嵌设置水平溢出: {idx_info['overflowX']}"
                report["index"][f"{theme}_{width}"] = idx_info
            ctx.close()
        browser.close()
finally:
    server.should_exit = True

print(json.dumps(report, ensure_ascii=False))
`;

test('QIN-801 AC1/AC2/AC3 真实计算样式验收: S4 分镜卡片与设置页侧栏在 724/900/1440/1920 × dark/light 下零 #e5e7eb 白边/白线', {
  skip: makeBrowserSkip(),
  timeout: 120_000,
}, async () => {
  const result = await new Promise((resolve, reject) => {
    const child = spawn(PYTHON_COMMAND, ['-u', '-'], {
      cwd: ROOT,
      env: {...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1'},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({code, stdout, stderr}));
    child.stdin.end(PY_BROWSER_AUDIT);
  });
  assert.equal(result.code, 0, `Chromium 实测验收失败:\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`);
  const lines = result.stdout.trim().split(/\r?\n/);
  const data = JSON.parse(lines[lines.length - 1]);
  assert.equal(data.s4.light_1440.surfaceBorder, 'rgb(198, 196, 188)');
  for (const theme of ['dark', 'light']) {
    assert.ok(data.s4[`${theme}_hover`] && data.s4[`${theme}_hover`] !== 'rgb(229, 231, 235)');
    for (const width of [724, 900, 1440, 1920]) {
      const k = `${theme}_${width}`;
      assert.equal(data.s4[k].badCount, 0);
      assert.ok(data.s4[k].overflowX <= 2);
      assert.equal(data.settings[k].brw, '0px');
      assert.equal(data.settings[k].bbw, '0px');
      assert.ok(data.settings[k].overflowX <= 2);
      assert.equal(data.index[k].visible, true);
      assert.equal(data.index[k].brw, '0px');
      assert.equal(data.index[k].bbw, '0px');
      assert.ok(data.index[k].overflowX <= 2);
    }
  }
});
