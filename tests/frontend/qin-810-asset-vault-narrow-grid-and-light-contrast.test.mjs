import { readCssAggregate } from './css-aggregate.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, spawn } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readRepo = (rel) => String(rel).endsWith('.css') ? readCssAggregate(path.join(ROOT, rel)) : readFileSync(path.join(ROOT, rel), 'utf8');
const TEST_FILE_REL = 'tests/frontend/qin-810-asset-vault-narrow-grid-and-light-contrast.test.mjs';

test('QIN-810 静态门禁: 窄屏单列规则覆盖三子页且优先级与源码顺序胜出，亮色元数据使用语义 Token', () => {
  const vaultCss = readRepo('web/css/pages/asset-vault.css');

  // 1) 保留宽屏三列规则（QIN-574 / QIN-580 零回归）
  const widePattern = /html\.vault-shell-embedded body\.gw-signal\.gw-page--asset-manager #assetManagerRoot:is\(\.asset-manager-root-page-prompts,\.asset-manager-root-page-lut,\.asset-manager-root-page-canvas-assets,\.asset-manager-root-page-workflows\)\s*\{[^}]*grid-template-columns:\s*0\s+minmax\(0,1fr\)\s+minmax\(280px,320px\)\s*!important;/;
  const wideMatch = vaultCss.match(widePattern);
  assert.ok(wideMatch, '必须保留宽屏四子页零宽首列规则（QIN-574/QIN-580 零回归）');

  // 2) @media (max-width: 900px) 内显式为三子页补齐单列轨道，且在宽屏规则之后
  const mediaStart = vaultCss.indexOf('@media (max-width: 900px)', wideMatch.index);
  assert.ok(mediaStart > wideMatch.index, '@media (max-width: 900px) 必须位于宽屏规则之后');
  const mediaEnd = vaultCss.indexOf('@media (max-width: 820px)', mediaStart);
  assert.ok(mediaEnd > mediaStart, '必须能定位到窄屏媒体查询块边界');
  const mediaBlock = vaultCss.slice(mediaStart, mediaEnd);
  assert.match(
    mediaBlock,
    /#assetManagerRoot:is\(\.asset-manager-root-page-canvas-assets,\.asset-manager-root-page-prompts,\.asset-manager-root-page-workflows\)\s*\{[^}]*grid-template-columns:\s*minmax\(0,1fr\)\s*!important;[^}]*grid-template-rows:\s*auto\s+auto\s+minmax\(360px,1fr\)\s+auto\s*!important;/,
    '窄屏媒体查询必须为 canvas-assets/prompts/workflows 显式声明单列 minmax(0,1fr) 与 4 行轨道',
  );
  assert.match(
    mediaBlock,
    /#assetManagerRoot:is\(\.asset-manager-root-page-canvas-assets,\.asset-manager-root-page-prompts,\.asset-manager-root-page-workflows\)\s*>\s*\.asset-panel\.asset-content\s*\{[^}]*grid-column:\s*1\s*!important;[^}]*grid-row:\s*3\s*!important;/,
    '三子页内容面板在窄屏下必须显式落入第 1 列第 3 行',
  );
  assert.match(
    mediaBlock,
    /#assetManagerRoot:is\(\.asset-manager-root-page-canvas-assets,\.asset-manager-root-page-prompts,\.asset-manager-root-page-workflows\)\s*>\s*\.asset-panel\.asset-detail\s*\{[^}]*grid-column:\s*1\s*!important;[^}]*grid-row:\s*4\s*!important;/,
    '三子页详情面板在窄屏下必须显式落入第 1 列第 4 行',
  );

  // 3) .detail-meta strong 与 span 不得继续硬编码浅灰 #e0e6ef / #7f8b9e，改为双主题语义 Token
  assert.doesNotMatch(
    vaultCss,
    /\.detail-meta\s+strong\s*\{\s*color:\s*#e0e6ef\s*;\s*\}/i,
    '.detail-meta strong 禁止继续硬编码浅灰 #e0e6ef',
  );
  assert.match(
    vaultCss,
    /\.detail-meta\s+strong\s*\{\s*color:\s*var\(--vault-text\)\s*;\s*\}/,
    '.detail-meta strong 必须使用语义 Token var(--vault-text)',
  );
  assert.match(
    vaultCss,
    /html\[data-theme="light"\][^\n]*\.detail-meta\s+strong\s*\{\s*color:\s*var\(--vault-text\)\s*;\s*\}/,
    '亮色主题下 .detail-meta strong 必须显式绑定 var(--vault-text)',
  );

  // 4) AC3 静态基线：library 既有宽屏/窄屏规则保持不变，与本票三子页选择器正交
  assert.match(
    vaultCss,
    /#assetManagerRoot\.asset-manager-root-library\s*\{[^}]*grid-template-columns:\s*0\s+minmax\(0,1fr\)\s+var\(--registry-detail-width,340px\)\s*!important;/,
    'library 宽屏零宽首列三列基线规则必须保持不变',
  );
  assert.match(
    mediaBlock,
    /#assetManagerRoot\.asset-manager-root-library\s*\{[^}]*grid-template-columns:\s*minmax\(0,1fr\)\s*!important;/,
    'library 窄屏单列基线规则必须保持不变',
  );
});

test('QIN-810 自包含守护: node-files.txt 登记唯一且无本地私有路径', () => {
  const manifest = readRepo('tests/frontend/node-files.txt')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  assert.equal(
    manifest.filter((x) => x === TEST_FILE_REL).length,
    1,
    `${TEST_FILE_REL} 必须在 node-files.txt 中登记且仅一次`,
  );
  const selfSrc = readRepo(TEST_FILE_REL);
  assert.ok(
    !/^[A-Za-z]:\\/.test(selfSrc) && !selfSrc.includes('.local/' + 'agent_tasks'),
    '入库测试不得硬编码本地绝对路径或私有目录',
  );
});

const PYTHON_COMMAND = process.env.PYTHON || 'python';
const PREFLIGHT_PY = String.raw`import importlib.util, os, shutil, sys
required = ('fastapi', 'playwright', 'gw')
missing = [name for name in required if importlib.util.find_spec(name) is None]
if missing:
    raise SystemExit('缺少浏览器验收运行时依赖: ' + ', '.join(missing))
chrome = shutil.which('chrome') or shutil.which('google-chrome') or shutil.which('chrome.exe')
if sys.platform == 'win32':
    roots = [os.environ.get('PROGRAMFILES'), os.environ.get('PROGRAMFILES(X86)'), os.environ.get('LOCALAPPDATA')]
    candidates = [os.path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe') for root in roots if root]
    chrome = chrome or next((p for p in candidates if os.path.isfile(p)), None)
if not chrome:
    from pathlib import Path
    pw_cache = Path.home() / 'AppData' / 'Local' / 'ms-playwright'
    cache2 = Path.home() / '.cache' / 'ms-playwright'
    if not (pw_cache.is_dir() or cache2.is_dir()):
        raise SystemExit('未找到系统 Chrome 或 Playwright Chromium 缓存')`;

function makeBrowserSkip() {
  const pre = spawnSync(PYTHON_COMMAND, ['-c', PREFLIGHT_PY], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (pre.status !== 0) {
    return `当前运行环境未提供 fastapi/Playwright/gw 或 Chrome 运行时：${(pre.stderr || pre.stdout || '').trim()}`;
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
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error(`Python 浏览器验收超时 (${timeoutMs}ms)\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.stdin.write(scriptText);
    child.stdin.end();
  });
}

const BROWSER_SKIP_REASON = makeBrowserSkip();

const BROWSER_VERIFICATION_PY = String.raw`
import json
import os
import re
import socket
import sys
import tempfile
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path.cwd()))

import uvicorn
from playwright.sync_api import sync_playwright

def parse_rgba(val):
    if not val:
        return None
    m = re.match(r"rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)", val)
    if not m:
        return None
    return (float(m.group(1)), float(m.group(2)), float(m.group(3)), float(m.group(4)) if m.group(4) is not None else 1.0)

def rel_luminance(rgb):
    def chan(c):
        s = c / 255.0
        return s / 12.92 if s <= 0.03928 else ((s + 0.055) / 1.055) ** 2.4
    return 0.2126 * chan(rgb[0]) + 0.7152 * chan(rgb[1]) + 0.0722 * chan(rgb[2])

def contrast_ratio(fg, bg):
    l1 = rel_luminance(fg)
    l2 = rel_luminance(bg)
    hi, lo = (l1, l2) if l1 >= l2 else (l2, l1)
    return (hi + 0.05) / (lo + 0.05)

def find_free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]

tmp_dir = Path(tempfile.mkdtemp(prefix="gw_qin810_"))
os.environ["GW_DATA_DIR"] = str(tmp_dir / "data")
os.environ["GW_LOCAL_AUTH_DB"] = str(tmp_dir / "data" / "auth" / "auth.sqlite3")
os.environ["GW_VIDEO_DATA_DIR"] = str(tmp_dir / "video")
os.environ["GW_LOG_DIR"] = str(tmp_dir / "logs")
os.environ["GW_TEMP_DIR"] = str(tmp_dir / "tmp")
os.environ["GW_AUTH_MODE"] = "local"

from gw.api.app import create_app

app = create_app()
port = find_free_port()
config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="error")
server = uvicorn.Server(config)
t = threading.Thread(target=server.run, daemon=True)
t.start()

origin = f"http://127.0.0.1:{port}"
deadline = time.time() + 15
while time.time() < deadline:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            break
    except OSError:
        time.sleep(0.1)

MOCK_CANVAS_ASSETS = {
    "items": [
        {
            "id": "ca-item-1",
            "name": "分镜首帧图_A.png",
            "kind": "image",
            "canvas_id": "canvas-alpha",
            "canvas_title": "测试画布 Alpha",
            "canvas_kind": "smart",
            "node_title": "文生图节点 A",
            "node_type": "image_gen",
            "url": "/static/vendor/luts/default-preview.png?v=1",
            "preview_url": "/static/vendor/luts/default-preview.png?v=1",
            "created_at": "2026-12-27T01:00:00Z",
            "canvas_updated_at": "2026-12-27T01:30:00Z",
        },
        {
            "id": "ca-item-2",
            "name": "分镜首帧图_B.png",
            "kind": "image",
            "canvas_id": "canvas-alpha",
            "canvas_title": "测试画布 Alpha",
            "canvas_kind": "smart",
            "node_title": "文生图节点 B",
            "node_type": "image_gen",
            "url": "/static/vendor/luts/default-preview.png?v=2",
            "preview_url": "/static/vendor/luts/default-preview.png?v=2",
            "created_at": "2026-12-27T02:00:00Z",
            "canvas_updated_at": "2026-12-27T02:30:00Z",
        },
    ],
    "canvases": [
        {
            "canvas_id": "canvas-alpha",
            "title": "测试画布 Alpha",
            "kind": "smart",
            "canvas_kind": "smart",
            "updated_at": "2026-12-27T02:30:00Z",
        }
    ],
}

MOCK_ASSET_LIBRARY = {
    "version": 1,
    "library": {
        "version": 1,
        "libraries": [
            {
                "id": "default",
                "name": "默认素材库",
                "version": 1,
                "categories": [
                    {
                        "id": "wf-cat-seed",
                        "name": "基础流程",
                        "type": "workflow",
                        "items": [
                            {
                                "id": "wf-item-1",
                                "name": "SDXL 基础出图流",
                                "kind": "comfyui",
                                "created_at": "2026-12-27T01:00:00Z",
                            },
                            {
                                "id": "wf-item-2",
                                "name": "视频插帧增强流",
                                "kind": "comfyui",
                                "created_at": "2026-12-27T02:00:00Z",
                            },
                        ],
                    }
                ],
            }
        ],
    },
    "libraries": [
        {
            "id": "default",
            "name": "默认素材库",
            "version": 1,
            "categories": [
                {
                    "id": "wf-cat-seed",
                    "name": "基础流程",
                    "type": "workflow",
                    "items": [
                        {
                            "id": "wf-item-1",
                            "name": "SDXL 基础出图流",
                            "kind": "comfyui",
                            "created_at": "2026-12-27T01:00:00Z",
                        },
                        {
                            "id": "wf-item-2",
                            "name": "视频插帧增强流",
                            "kind": "comfyui",
                            "created_at": "2026-12-27T02:00:00Z",
                        },
                    ],
                }
            ],
        }
    ],
}

MOCK_PROMPT_LIBRARIES = {
    "version": 1,
    "library": {
        "version": 1,
        "libraries": [
            {
                "id": "system",
                "library_id": "system",
                "name": "系统提示词库",
                "system": True,
                "readonly": True,
                "categories": [{"id": "cinematic", "category_id": "cinematic", "name": "电影镜头"}],
                "items": [
                    {
                        "id": "pm-item-1",
                        "item_id": "pm-item-1",
                        "library_id": "system",
                        "name": "赛博雨夜镜头",
                        "category": "cinematic",
                        "scene": "夜景定场镜头",
                        "positive": "cinematic neon rain street, anamorphic lens, 35mm film grain",
                        "negative": "blurry, lowres",
                        "created_at": "2026-12-27T01:00:00Z",
                    },
                    {
                        "id": "pm-item-2",
                        "item_id": "pm-item-2",
                        "library_id": "system",
                        "name": "晨雾山谷航拍",
                        "category": "cinematic",
                        "scene": "开场空镜",
                        "positive": "misty mountain valley at sunrise, volumetric light, drone wide shot",
                        "negative": "overexposed, watermark",
                        "created_at": "2026-12-27T02:00:00Z",
                    },
                ],
            }
        ],
    },
}

MEASURE_PANEL_JS = """
(cfg) => {
  const root = document.getElementById('assetManagerRoot');
  if (!root) return { error: 'missing #assetManagerRoot' };
  const rootRect = root.getBoundingClientRect();
  const rootStyle = getComputedStyle(root);
  const content = root.querySelector('.asset-panel.asset-content, .inbox-content, .registry-content');
  const detail = root.querySelector('.asset-panel.asset-detail, .registry-detail-panel');
  const toolbar = root.querySelector('.registry-toolbar');
  const cRect = content ? content.getBoundingClientRect() : null;
  const dRect = detail ? detail.getBoundingClientRect() : null;
  const tRect = toolbar ? toolbar.getBoundingClientRect() : null;
  const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;

  let cardReport = null;
  if (cfg.cardSelector) {
    const cards = Array.from(root.querySelectorAll(cfg.cardSelector));
    if (cards.length >= 2) {
      const target = cards[1];
      target.scrollIntoView({ block: 'center', inline: 'center' });
      const r = target.getBoundingClientRect();
      const cx = r.left + Math.min(r.width * 0.5, 40);
      const cy = r.top + Math.min(r.height * 0.5, 24);
      const hit = document.elementFromPoint(cx, cy);
      const hitInsideCard = Boolean(hit && (hit === target || target.contains(hit)));
      cardReport = {
        count: cards.length,
        rect: { x: Math.round(r.left * 10) / 10, y: Math.round(r.top * 10) / 10, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 },
        cx, cy,
        hitTag: hit ? hit.tagName + '.' + String(hit.className || '') : null,
        hitInsideCard,
        wasActive: target.classList.contains('active'),
      };
    } else {
      cardReport = { count: cards.length };
    }
  }

  return {
    className: root.className,
    viewportW: window.innerWidth,
    gridTemplateColumns: rootStyle.gridTemplateColumns,
    gridTemplateRows: rootStyle.gridTemplateRows,
    rootW: rootRect.width,
    contentW: cRect ? cRect.width : -1,
    contentH: cRect ? cRect.height : -1,
    detailW: dRect ? dRect.width : -1,
    toolbarW: tRect ? tRect.width : -1,
    docOverflow,
    cardReport,
  };
}
"""

MEASURE_CONTRAST_JS = """
() => {
  const metas = Array.from(document.querySelectorAll('#assetManagerRoot .detail-meta'));
  const samples = [];
  for (const meta of metas) {
    const mStyle = getComputedStyle(meta);
    const bgColor = mStyle.backgroundColor;
    const bgImg = mStyle.backgroundImage || '';
    const rgbMatches = bgImg.match(/rgba?\\(\\s*[\\d.]+\\s*,\\s*[\\d.]+\\s*,\\s*[\\d.]+(?:\\s*,\\s*[\\d.]+)?\\s*\\)/g);
    const bgCandidates = rgbMatches && rgbMatches.length ? rgbMatches : [bgColor];
    const strong = meta.querySelector('strong');
    const span = meta.querySelector('span');
    if (strong) {
      samples.push({
        role: 'strong',
        text: (strong.textContent || '').trim(),
        fg: getComputedStyle(strong).color,
        bgCandidates,
      });
    }
    if (span) {
      samples.push({
        role: 'span',
        text: (span.textContent || '').trim(),
        fg: getComputedStyle(span).color,
        bgCandidates,
      });
    }
  }
  return samples;
}
"""

MEASURE_SELECTION_JS = """
(sel) => {
  const cards = Array.from(document.querySelectorAll('#assetManagerRoot ' + sel));
  const c1 = cards[0], c2 = cards[1];
  const snapBadges = (el) => {
    if (!el) return [];
    const nodes = Array.from(el.querySelectorAll('span, small, strong, em, p, [class*="badge"], [class*="tag"], [class*="chip"], [class*="status"], [class*="count"], [class*="meta"]'));
    return nodes
      .map((n) => {
        const s = getComputedStyle(n);
        const r = n.getBoundingClientRect();
        const text = (n.textContent || '').trim();
        return {
          text,
          visible: r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity || '1') > 0,
          color: s.color,
        };
      })
      .filter((x) => x.text.length > 0);
  };
  const snapStyle = (el) => {
    if (!el) return {};
    const s = getComputedStyle(el);
    return {
      borderColor: s.borderColor,
      borderTopColor: s.borderTopColor,
      boxShadow: s.boxShadow,
      backgroundColor: s.backgroundColor,
      backgroundImage: s.backgroundImage,
      outlineColor: s.outlineColor,
      color: s.color,
    };
  };
  const s1 = snapStyle(c1);
  const s2 = snapStyle(c2);
  const diffKeys = Object.keys(s1).filter((k) => s1[k] !== s2[k]);
  return {
    c1Active: c1 ? c1.classList.contains('active') : null,
    c2Active: c2 ? c2.classList.contains('active') : null,
    c1Style: s1,
    c2Style: s2,
    visualDiffKeys: diffKeys,
    c2Badges: snapBadges(c2),
  };
}
"""

def switch_tab(target_frame, tab_id, timeout_sec=12.0):
    if tab_id == "inbox":
        target_class = "asset-manager-root-page-inbox"
    elif tab_id == "registry":
        target_class = "asset-manager-root-registry"
    else:
        target_class = f"asset-manager-root-page-{tab_id}"

    deadline = time.time() + timeout_sec
    last_state = None
    while time.time() < deadline:
        if tab_id == "inbox":
            target_frame.evaluate("""() => {
                if (window.GWAssetTreeBridge && typeof window.GWAssetTreeBridge.activate === 'function') {
                    window.GWAssetTreeBridge.activate('mine:inbox');
                    return true;
                }
                return false;
            }""")
        else:
            target_frame.wait_for_selector(f'#assetBoardTabs [data-tab="{tab_id}"]', state="attached", timeout=5000)
            target_frame.evaluate("""(tab) => {
                const btn = document.querySelector('#assetBoardTabs [data-tab="' + tab + '"]');
                if (btn) btn.click();
            }""", tab_id)
        time.sleep(0.15)
        state = target_frame.evaluate("""(cfg) => {
            const root = document.getElementById('assetManagerRoot');
            const btn = cfg.tab === 'inbox' ? null : document.querySelector('#assetBoardTabs [data-tab="' + cfg.tab + '"]');
            return {
                hasClass: Boolean(root && root.classList.contains(cfg.cls)),
                className: root ? root.className : '',
                btnActive: btn ? (btn.classList.contains('active') || btn.getAttribute('aria-selected') === 'true') : true,
            };
        }""", {"tab": tab_id, "cls": target_class})
        last_state = state
        if state["hasClass"] and state["btnActive"]:
            # Confirm stability so late async board restoration does not overwrite it
            time.sleep(0.15)
            stable = target_frame.evaluate("""(cfg) => {
                const root = document.getElementById('assetManagerRoot');
                const btn = cfg.tab === 'inbox' ? null : document.querySelector('#assetBoardTabs [data-tab="' + cfg.tab + '"]');
                return Boolean(root && root.classList.contains(cfg.cls)) && (btn ? (btn.classList.contains('active') || btn.getAttribute('aria-selected') === 'true') : true);
            }""", {"tab": tab_id, "cls": target_class})
            if stable:
                return
    raise RuntimeError(f"switch_tab({tab_id}) failed to stabilize within {timeout_sec}s; last_state={last_state}")

def verify_click_selection(click_page, eval_frame, card_sel, key, results, failures, offset_x=0.0, offset_y=0.0):
    before = eval_frame.evaluate(MEASURE_SELECTION_JS, card_sel)
    before_badges = before["c2Badges"]
    card_pos = eval_frame.evaluate("""(sel) => {
        const cards = Array.from(document.querySelectorAll('#assetManagerRoot ' + sel));
        const target = cards[1];
        if (!target) return null;
        target.scrollIntoView({ block: 'center', inline: 'center' });
        const r = target.getBoundingClientRect();
        return { cx: r.left + Math.min(r.width * 0.5, 40), cy: r.top + Math.min(r.height * 0.5, 24) };
    }""", card_sel)
    if not card_pos:
        failures.append(f"Selection {key}: missing 2nd card for click")
        return
    click_page.mouse.click(offset_x + card_pos["cx"], offset_y + card_pos["cy"])
    click_page.mouse.move(1, 1)
    click_page.wait_for_timeout(240)
    after = eval_frame.evaluate(MEASURE_SELECTION_JS, card_sel)
    after_badges = after["c2Badges"]
    before_texts = [b["text"] for b in before_badges]
    after_texts = [b["text"] for b in after_badges]
    all_visible = all(b["visible"] for b in after_badges) if after_badges else True
    all_colored = all(bool(b.get("color")) and b["color"] not in ("rgba(0, 0, 0, 0)", "transparent") for b in after_badges) if after_badges else True
    badges_preserved = len(after_badges) >= len(before_badges) and all(t in after_texts for t in before_texts) and all_visible and all_colored
    results["selection"][key] = {
        "c1Active": after["c1Active"],
        "c2Active": after["c2Active"],
        "visualDiffKeys": after["visualDiffKeys"],
        "c1Border": after["c1Style"].get("borderColor"),
        "c2Border": after["c2Style"].get("borderColor"),
        "c1Bg": after["c1Style"].get("backgroundColor"),
        "c2Bg": after["c2Style"].get("backgroundColor"),
        "badgeCountBefore": len(before_badges),
        "badgeCountAfter": len(after_badges),
        "badgesAllColored": all_colored,
        "badgesPreserved": badges_preserved,
    }
    if not (after["c2Active"] is True and after["c1Active"] is False):
        failures.append(f"Selection {key}: click did not mutually switch active ({after['c1Active']} -> {after['c2Active']})")
    if not after["visualDiffKeys"]:
        failures.append(f"Selection {key}: active vs inactive card has no distinguishable computed style")
    if not badges_preserved:
        failures.append(f"Selection {key}: parallel badges/meta degraded after select (before={before_badges}, after={after_badges})")
    # Reset back to 1st card
    c1_pos = eval_frame.evaluate("""(sel) => {
        const c1 = document.querySelector('#assetManagerRoot ' + sel);
        if (!c1) return null;
        c1.scrollIntoView({ block: 'center', inline: 'center' });
        const r = c1.getBoundingClientRect();
        return { cx: r.left + Math.min(r.width * 0.5, 40), cy: r.top + Math.min(r.height * 0.5, 24) };
    }""", card_sel)
    if c1_pos:
        click_page.mouse.click(offset_x + c1_pos["cx"], offset_y + c1_pos["cy"])
        click_page.wait_for_timeout(60)

results = {"ac1": {}, "ac2": {}, "ac3": {}, "selection": {}}
failures = []

browser = None
try:
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            viewport={"width": 1440, "height": 900},
            extra_http_headers={
                "Authorization": "Bearer cleanroom-test",
                "X-User-Role": "admin",
                "X-User-Id": "qin810-audit",
            },
        )

        context.route("**/api/canvas-assets", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(MOCK_CANVAS_ASSETS)))
        context.route("**/api/canvas-assets?*", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(MOCK_CANVAS_ASSETS)))
        context.route("**/api/asset-library", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(MOCK_ASSET_LIBRARY)))
        context.route("**/api/prompt-libraries", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(MOCK_PROMPT_LIBRARIES)))
        context.route("**/api/prompt-libraries?*", lambda route: route.fulfill(status=200, content_type="application/json", body=json.dumps(MOCK_PROMPT_LIBRARIES)))

        page = context.new_page()

        viewports = [724, 900, 1440, 1920]
        tabs = [
            ("canvas-assets", "[data-canvas-asset-card]"),
            ("prompts", "[data-prompt-row]"),
            ("workflows", "[data-workflow-card]"),
        ]

        # === 1. Direct embed: /static/embeds/asset-manager.html?vault=1 ===
        page.set_viewport_size({"width": 724, "height": 900})
        page.goto(f"{origin}/static/embeds/asset-manager.html?vault=1", wait_until="domcontentloaded")
        page.wait_for_function("() => Boolean(window.GWAssetTreeBridge) && Boolean(document.querySelector('#assetBoardTabs [data-tab=\"registry\"]'))", timeout=15000)
        page.wait_for_timeout(300)

        for tab_id, card_sel in tabs:
            switch_tab(page, tab_id)
            page.wait_for_selector(card_sel, timeout=15000)
            page.wait_for_timeout(150)

            for theme in ("dark", "light"):
                page.evaluate(f"""() => {{
                    localStorage.setItem('studio_theme', '{theme}');
                    localStorage.setItem('canvas_theme', '{theme}');
                    localStorage.setItem('theme', '{theme}');
                    document.documentElement.dataset.theme = '{theme}';
                }}""")
                for vw in viewports:
                    page.set_viewport_size({"width": vw, "height": 900})
                    page.wait_for_timeout(80)
                    m = page.evaluate(MEASURE_PANEL_JS, {"cardSelector": card_sel})
                    key = f"{theme}@{vw}/{tab_id}"
                    results["ac1"][key] = {
                        "contentW": round(m["contentW"], 1),
                        "detailW": round(m["detailW"], 1),
                        "docOverflow": round(m["docOverflow"], 1),
                        "gridCols": m["gridTemplateColumns"],
                        "hitInsideCard": m["cardReport"]["hitInsideCard"] if m["cardReport"] else False,
                    }
                    if m["contentW"] < 260:
                        failures.append(f"AC1 {key}: .asset-content width too small ({m['contentW']})")
                    if m["detailW"] < 240:
                        failures.append(f"AC1 {key}: .asset-detail width too small ({m['detailW']})")
                    if m["docOverflow"] > 4:
                        failures.append(f"AC1 {key}: horizontal overflow {m['docOverflow']}px")
                    if not m["cardReport"] or not m["cardReport"].get("hitInsideCard"):
                        failures.append(f"AC1 {key}: elementFromPoint missed card ({m['cardReport']})")

                    # Real coordinate click + selection distinction & badge fidelity at 724px & 1440px
                    if vw in (724, 1440) and m["cardReport"] and m["cardReport"].get("hitInsideCard"):
                        verify_click_selection(page, page, card_sel, key, results, failures)

                    # AC2: Measure .detail-meta contrast on canvas-assets & workflows
                    if vw == 724 and tab_id in ("canvas-assets", "workflows"):
                        samples = page.evaluate(MEASURE_CONTRAST_JS)
                        if not samples:
                            failures.append(f"AC2 {key}: no .detail-meta elements rendered")
                        min_strong = 999.0
                        min_span = 999.0
                        for s in samples:
                            fg = parse_rgba(s["fg"])
                            for bg_str in s["bgCandidates"]:
                                bg = parse_rgba(bg_str)
                                if fg and bg:
                                    cr = contrast_ratio(fg, bg)
                                    if s["role"] == "strong":
                                        min_strong = min(min_strong, cr)
                                    else:
                                        min_span = min(min_span, cr)
                        results["ac2"][f"{theme}/{tab_id}"] = {
                            "min_strong_cr": round(min_strong, 2),
                            "min_span_cr": round(min_span, 2),
                            "sample_count": len(samples),
                        }
                        if min_strong < 4.5:
                            failures.append(f"AC2 {theme}/{tab_id}: .detail-meta strong contrast {min_strong:.2f} < 4.5")
                        if min_span < 4.5:
                            failures.append(f"AC2 {theme}/{tab_id}: .detail-meta span contrast {min_span:.2f} < 4.5")

        # === 2. AC3: inbox, lut, registry & library-class baseline track zero regression across 724 / 900 / 1440 / 1920 ===
        for tab_id in ("inbox", "lut", "registry"):
            switch_tab(page, tab_id)
            page.wait_for_timeout(120)
            for vw in viewports:
                page.set_viewport_size({"width": vw, "height": 900})
                page.wait_for_timeout(80)
                m = page.evaluate(MEASURE_PANEL_JS, {"cardSelector": None})
                cols = [c for c in (m["gridTemplateColumns"] or "").split() if c]
                key = f"{vw}/{tab_id}"
                results["ac3"][key] = {
                    "contentW": round(m["contentW"], 1),
                    "docOverflow": round(m["docOverflow"], 1),
                    "gridCols": m["gridTemplateColumns"],
                }
                if m["contentW"] < 260:
                    failures.append(f"AC3 {key}: content width regressed ({m['contentW']})")
                if m["docOverflow"] > 4:
                    failures.append(f"AC3 {key}: horizontal overflow {m['docOverflow']}px")
                if vw <= 900:
                    if len(cols) != 1:
                        failures.append(f"AC3 {key}: expected 1 column on narrow viewport, got {m['gridTemplateColumns']}")
                else:
                    if tab_id in ("inbox", "registry") and not (len(cols) == 2 and cols[0] == "0px"):
                        failures.append(f"AC3 {key}: baseline 2-col track regressed ({m['gridTemplateColumns']})")
                    if tab_id == "lut" and not (len(cols) == 3 and cols[0] == "0px"):
                        failures.append(f"AC3 {key}: baseline 3-col track regressed ({m['gridTemplateColumns']})")

        # Verify .asset-manager-root-library CSS baseline track rules in an isolated static fixture page
        # (loads production stylesheets without asset-manager.js so board scripts cannot overwrite #assetManagerRoot.className)
        lib_fixture_html = f"""<!DOCTYPE html>
<html lang="zh-CN" class="vault-shell-embedded studio-theme-dark theme-dark" data-theme="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="{origin}/static/css/base/hardware-tokens.css">
  <link rel="stylesheet" href="{origin}/static/css/base/hardware-design-system.css">
  <link rel="stylesheet" href="{origin}/static/css/pages/asset-hardware-theme.css">
  <link rel="stylesheet" href="{origin}/static/css/pages/asset-manager.css">
  <link rel="stylesheet" href="{origin}/static/css/pages/asset-vault.css">
</head>
<body class="gw-signal gw-page--asset-manager gw-type-body-md">
  <div class="asset-page">
    <main id="assetManagerRoot" class="asset-manager-root asset-manager-root-library">
      <div class="registry-overview-shell"></div>
      <nav class="library-board-nav"></nav>
      <section class="registry-content"></section>
      <aside class="registry-detail-panel"></aside>
    </main>
  </div>
</body>
</html>"""
        lib_page = context.new_page()
        try:
            lib_page.route(
                "**/__qin810_library_fixture__.html",
                lambda route: route.fulfill(status=200, content_type="text/html; charset=utf-8", body=lib_fixture_html),
            )
            lib_page.set_viewport_size({"width": 724, "height": 900})
            lib_page.goto(f"{origin}/__qin810_library_fixture__.html", wait_until="load")
            for vw in viewports:
                lib_page.set_viewport_size({"width": vw, "height": 900})
                lib_page.wait_for_timeout(40)
                lib_probe = lib_page.evaluate("""() => {
                    const root = document.getElementById('assetManagerRoot');
                    return {
                        hasLibraryClass: Boolean(root && root.classList.contains('asset-manager-root-library')),
                        hasVaultEmbedded: document.documentElement.classList.contains('vault-shell-embedded'),
                        className: root ? root.className : '',
                        gridCols: root ? getComputedStyle(root).gridTemplateColumns : '',
                    };
                }""")
                cols_str = lib_probe["gridCols"]
                cols = [c for c in (cols_str or "").split() if c]
                key = f"{vw}/library-class"
                results["ac3"][key] = {
                    "gridCols": cols_str,
                    "hasLibraryClass": lib_probe["hasLibraryClass"],
                    "hasVaultEmbedded": lib_probe["hasVaultEmbedded"],
                }
                if not lib_probe["hasLibraryClass"] or not lib_probe["hasVaultEmbedded"]:
                    failures.append(
                        f"AC3 {key}: library fixture context invalid (className={lib_probe['className']!r}, vaultEmbedded={lib_probe['hasVaultEmbedded']})"
                    )
                if vw <= 900 and len(cols) != 1:
                    failures.append(f"AC3 {key}: library narrow single-col baseline regressed ({cols_str}, className={lib_probe['className']!r})")
                if vw > 900 and not (len(cols) == 3 and cols[0] == "0px"):
                    failures.append(f"AC3 {key}: library wide zero-first-col baseline regressed ({cols_str}, className={lib_probe['className']!r})")
        finally:
            lib_page.close()

        # === 3. Real outer shell /static/pages/assets.html verification across 724 / 900 / 1440 / 1920 ===
        page.set_viewport_size({"width": 724, "height": 900})
        page.goto(f"{origin}/static/pages/assets.html", wait_until="domcontentloaded")
        page.wait_for_selector("#assetVaultFrame", timeout=15000)
        iframe_el = page.query_selector("#assetVaultFrame")
        content_frame = iframe_el.content_frame()
        content_frame.wait_for_function("() => Boolean(window.GWAssetTreeBridge) && Boolean(document.querySelector('#assetBoardTabs [data-tab=\"registry\"]'))", timeout=15000)
        page.wait_for_timeout(200)

        for tab_id, card_sel in tabs:
            switch_tab(content_frame, tab_id)
            content_frame.wait_for_selector(card_sel, timeout=15000)
            for vw in viewports:
                page.set_viewport_size({"width": vw, "height": 900})
                page.wait_for_timeout(100)
                m = content_frame.evaluate(MEASURE_PANEL_JS, {"cardSelector": card_sel})
                key = f"shell@{vw}/{tab_id}"
                results["ac1"][key] = {
                    "iframeW": m["viewportW"],
                    "contentW": round(m["contentW"], 1),
                    "detailW": round(m["detailW"], 1),
                    "hitInsideCard": m["cardReport"]["hitInsideCard"] if m["cardReport"] else False,
                }
                if m["contentW"] < 220:
                    failures.append(f"AC1 {key}: shell iframe .asset-content width too small ({m['contentW']})")
                if not m["cardReport"] or not m["cardReport"].get("hitInsideCard"):
                    failures.append(f"AC1 {key}: shell iframe elementFromPoint missed card ({m['cardReport']})")
                if vw in (724, 1440) and m["cardReport"] and m["cardReport"].get("hitInsideCard"):
                    box = iframe_el.bounding_box()
                    if box:
                        verify_click_selection(page, content_frame, card_sel, key, results, failures, offset_x=box["x"], offset_y=box["y"])
finally:
    if browser is not None:
        try:
            browser.close()
        except Exception:
            pass
    server.should_exit = True
    t.join(timeout=3)

print("QIN810_BROWSER_RESULT:" + json.dumps({"ok": len(failures) == 0, "failures": failures, "results": results}, ensure_ascii=False))
if failures:
    sys.exit(1)
`;

test('QIN-810 浏览器真实验收: 724/900/1440/1920 × dark/light 布局、坐标点击、选中态、对比度与 AC3 零回归', { skip: BROWSER_SKIP_REASON, timeout: 180_000 }, async () => {
  const res = await runPythonSuite(BROWSER_VERIFICATION_PY, 170_000);
  assert.equal(
    res.code,
    0,
    `浏览器验收失败 (exit=${res.code}):\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
  const line = res.stdout.split(/\r?\n/).find((l) => l.startsWith('QIN810_BROWSER_RESULT:'));
  assert.ok(line, `未收到浏览器验收结果行\nstdout:\n${res.stdout}`);
  const parsed = JSON.parse(line.slice('QIN810_BROWSER_RESULT:'.length));
  assert.equal(parsed.ok, true, `浏览器验收断言失败: ${JSON.stringify(parsed.failures)}`);
  if (process.env.QIN810_PRINT_METRICS === '1') {
    console.log(JSON.stringify(parsed.results, null, 2));
  }
});
