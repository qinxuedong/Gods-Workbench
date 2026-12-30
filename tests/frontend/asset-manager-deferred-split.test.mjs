/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const AM_DIR = path.join(ROOT, 'web/js/modules/asset-manager');
const MAIN_PATH = path.join(ROOT, 'web/js/modules/asset-manager.js');

const SPLIT_DOMAINS = [
  {
    domain: 'preview',
    facade: 'preview.js',
    requiredSubmodules: [
      'preview-image.js',
      'preview-video.js',
      'preview-audio.js',
      'preview-document.js',
      'preview-lightbox.js',
    ],
  },
  {
    domain: 'settings',
    facade: 'settings.js',
    requiredSubmodules: [
      'settings-roots.js',
      'settings-index-jobs.js',
      'settings-thumbnails.js',
      'settings-preferences.js',
    ],
  },
  {
    domain: 'organize',
    facade: 'organize.js',
    requiredSubmodules: [
      'organize-folders.js',
      'organize-batch-ops.js',
      'organize-dialogs.js',
    ],
  },
  {
    domain: 'media-canvas',
    facade: 'media-canvas.js',
    requiredSubmodules: [
      'media-canvas-viewport.js',
      'media-canvas-annotations.js',
      'media-canvas-timeline.js',
    ],
  },
];

const TEMP_TREES = [];
let uninstallDom = null;

function stubEl() {
  return {
    nodeType: 1,
    tagName: 'DIV',
    style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } },
    dataset: {},
    children: [],
    childNodes: [],
    attributes: [],
    innerHTML: '',
    textContent: '',
    value: '',
    checked: false,
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollLeft: 0,
    clientWidth: 1200,
    clientHeight: 800,
    offsetWidth: 1200,
    offsetHeight: 800,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    removeEventListener() {},
    appendChild(child) { this.children.push(child); return child; },
    insertBefore(child) { this.children.push(child); return child; },
    removeChild() {},
    remove() {},
    append() {},
    prepend() {},
    replaceWith() {},
    querySelector() { return stubEl(); },
    querySelectorAll() { return []; },
    getAttribute() { return null; },
    setAttribute() {},
    removeAttribute() {},
    hasAttribute() { return false; },
    closest() { return null; },
    contains() { return false; },
    matches() { return false; },
    focus() {},
    blur() {},
    click() {},
    select() {},
    insertAdjacentHTML() {},
    scrollIntoView() {},
    getBoundingClientRect() {
      return { top: 0, left: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0 };
    },
    animate() { return { finished: Promise.resolve(), cancel() {} }; },
    cloneNode() { return stubEl(); },
    getContext() { return null; },
    toDataURL() { return 'data:,'; },
  };
}

function installMinimalDom() {
  const saved = new Map();
  const put = (key, value) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const storage = {
    getItem() { return null; },
    setItem() {},
    removeItem() {},
    clear() {},
    key() { return null; },
    length: 0,
  };
  const doc = {
    readyState: 'complete',
    documentElement: stubEl(),
    head: stubEl(),
    body: stubEl(),
    getElementById() { return stubEl(); },
    querySelector() { return stubEl(); },
    querySelectorAll() { return []; },
    createElement() { return stubEl(); },
    createDocumentFragment() { return stubEl(); },
    createTextNode() { return stubEl(); },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; },
    contains() { return false; },
    cookie: '',
    visibilityState: 'visible',
    hidden: false,
    activeElement: null,
    fonts: { ready: Promise.resolve(), addEventListener() {} },
    adoptedStyleSheets: [],
  };
  put('document', doc);
  put('localStorage', storage);
  put('sessionStorage', storage);
  put('location', {
    search: '',
    href: 'http://127.0.0.1:2097/static/embeds/asset-manager.html',
    pathname: '/static/embeds/asset-manager.html',
    origin: 'http://127.0.0.1:2097',
    hash: '',
    host: '127.0.0.1:2097',
    protocol: 'http:',
    assign() {},
    replace() {},
    reload() {},
  });
  put('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  put('requestAnimationFrame', (cb) => setTimeout(() => cb(Date.now()), 0));
  put('cancelAnimationFrame', (id) => clearTimeout(id));
  put('requestIdleCallback', (cb) => setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0));
  put('cancelIdleCallback', (id) => clearTimeout(id));
  put('navigator', { userAgent: 'node', clipboard: { writeText: async () => {}, readText: async () => '' } });
  put('window', globalThis);
  put('parent', globalThis);
  put('top', globalThis);
  put('self', globalThis);
  put('addEventListener', () => {});
  put('removeEventListener', () => {});
  put('dispatchEvent', () => true);
  put('isSecureContext', false);
  put('getComputedStyle', () => ({ getPropertyValue() { return ''; } }));
  put('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
  put('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  put('MutationObserver', class { observe() {} disconnect() {} takeRecords() { return []; } });
  put('Event', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
  put('CustomEvent', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
  put('DOMParser', class { parseFromString() { return doc; } });
  return () => {
    for (const [key, desc] of saved) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  };
}

function makeTempEsmTree() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gw-am-split-')));
  cpSync(path.join(ROOT, 'web', 'js'), path.join(root, 'web', 'js'), { recursive: true });
  writeFileSync(path.join(root, 'package.json'), '{"type": "module"}\n', 'utf8');
  TEMP_TREES.push(root);
  return root;
}

after(() => {
  for (const dir of TEMP_TREES.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  if (uninstallDom) {
    uninstallDom();
    uninstallDom = null;
  }
});

test('四大延后域门面与子模块行数达标且零工单日记注释', () => {
  const allFiles = readdirSync(AM_DIR).filter((name) => name.endsWith('.js')).sort();
  const ticketCommentRe = /\/\/[^\n]*\b(?:QIN|ISSUE|PR)-\d+\b/i;

  for (const spec of SPLIT_DOMAINS) {
    const facadePath = path.join(AM_DIR, spec.facade);
    assert.ok(existsSync(facadePath), `缺少域门面: ${spec.facade}`);
    const facadeText = readFileSync(facadePath, 'utf8');
    const facadeLines = facadeText.split(/\r?\n/).length;
    assert.ok(facadeLines <= 200, `${spec.facade} 行数超限: ${facadeLines} > 200`);
    assert.doesNotMatch(facadeText, ticketCommentRe, `${spec.facade} 不得残留工单日记注释`);

    const prefix = `${spec.domain}-`;
    const submodules = allFiles.filter((name) => name.startsWith(prefix));
    assert.ok(submodules.length >= spec.requiredSubmodules.length, `${spec.domain} 拆分子模块数量不足`);

    for (const reqSub of spec.requiredSubmodules) {
      assert.ok(submodules.includes(reqSub), `${spec.domain} 缺少必需子模块: ${reqSub}`);
      assert.ok(
        facadeText.includes(`./${reqSub}`),
        `${spec.facade} 必须显式接入或重导出 ${reqSub}`,
      );
    }

    for (const sub of submodules) {
      const subText = readFileSync(path.join(AM_DIR, sub), 'utf8');
      const subLines = subText.split(/\r?\n/).length;
      assert.ok(subLines <= 600, `${sub} 行数超限: ${subLines} > 600`);
      assert.doesNotMatch(subText, ticketCommentRe, `${sub} 不得残留工单日记注释`);
    }
  }
});

test('真实 ESM 加载四大拆分域后 GW_DEFERRED 函数面闭合且跨子模块真实执行无回归', async () => {
  if (!uninstallDom) uninstallDom = installMinimalDom();
  const root = makeTempEsmTree();
  const amRoot = path.join(root, 'web', 'js', 'modules', 'asset-manager');
  const stateMod = await import(pathToFileURL(path.join(amRoot, 'state.js')).href);
  const { GW_DEFERRED } = stateMod;

  const loadedNamespaces = new Map();
  for (const spec of SPLIT_DOMAINS) {
    const ns = await import(pathToFileURL(path.join(amRoot, spec.facade)).href);
    loadedNamespaces.set(spec.domain, ns);
    assert.ok(
      GW_DEFERRED[spec.domain] && typeof GW_DEFERRED[spec.domain] === 'object',
      `GW_DEFERRED['${spec.domain}'] 未在真实加载后注册`,
    );
  }

  // 主文件所有 gwCall('<domain>', '<fn>') 调用必须全部落在注册面上。
  const mainSource = readFileSync(MAIN_PATH, 'utf8');
  const domainNames = new Set(SPLIT_DOMAINS.map((item) => item.domain));
  const missingCalls = [];
  for (const match of mainSource.matchAll(/gwCall\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]+)['"]/g)) {
    const [, domain, fnName] = match;
    if (!domainNames.has(domain)) continue;
    if (typeof GW_DEFERRED[domain]?.[fnName] !== 'function') {
      missingCalls.push(`${domain}.${fnName}`);
    }
  }
  assert.deepEqual(missingCalls, [], `主文件调用了未注册的延后域函数: ${missingCalls.join(', ')}`);

  // 真实跨子模块纯逻辑执行验证（覆盖四域关键导出函数）。
  const settingsNs = loadedNamespaces.get('settings');
  assert.equal(settingsNs.isAbsoluteDirectoryPath('D:/Media/Library'), true);
  assert.equal(settingsNs.isAbsoluteDirectoryPath('relative/path'), false);
  assert.equal(typeof settingsNs.storageNewExtraId, 'function');
  assert.match(settingsNs.storageNewExtraId(), /^local_extra_/);

  const organizeNs = loadedNamespaces.get('organize');
  assert.equal(organizeNs.normalizeRelativePath('\\shots\\scene_01\\hero.png/'), 'shots/scene_01/hero.png');
  assert.equal(organizeNs.assetKindLabel({ media_kind: 'video', name: 'clip.mp4' }), '视频');

  const previewNs = loadedNamespaces.get('preview');
  assert.equal(typeof previewNs.normalizeDetailTextZoom, 'function');
  assert.equal(previewNs.normalizeDetailTextZoom(1.5), 1.5);
  assert.equal(previewNs.normalizeDetailTextZoom(9.9), 2);
  assert.equal(typeof GW_DEFERRED.preview.openRegistryAssetFullscreenViewer, 'function');

  const mediaCanvasNs = loadedNamespaces.get('media-canvas');
  assert.equal(typeof mediaCanvasNs.buildDetailMediaProgressiveMarkup, 'function');
  assert.equal(typeof GW_DEFERRED['media-canvas'].undoDetailMediaCanvas, 'function');
  assert.equal(typeof GW_DEFERRED['media-canvas'].handleCoverflowChange, 'function');
});
