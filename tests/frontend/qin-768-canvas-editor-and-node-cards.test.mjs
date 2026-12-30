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

/**
 * QIN-768 (#1084)：画布常用节点卡片组件库、Tab/右键节点创建菜单与核心编辑交互行为回归测试。
 * 真实加载产品脚本（canvas-gate-node.js、canvas-node-cards.js、canvas-node-menu.js、canvas-workspace.js）
 * 到真实 DOM 宿主中验证运行行为，绝不使用源码文本匹配代替运行行为验证。
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const CATALOG_FIXTURE = {
  version: 'gw.canvas-node-catalog/v1',
  total: 15,
  categories: [
    { category: 'input_asset', label: '输入与素材', kinds: ['text_prompt', 'image_asset', 'video_asset', 'audio_asset'] },
    { category: 'script_camera', label: '编剧与镜头', kinds: ['llm_generate', 'shot_frame', 'camera_radar'] },
    { category: 'ai_generate', label: 'AI 多模态生成', kinds: ['image_generate', 'video_i2v', 'audio_tts', 'workflow_tool'] },
    { category: 'review_control', label: '审批与控流', kinds: ['gate', 'contact_sheet'] },
    { category: 'group_export', label: '编组与落盘', kinds: ['scene_swimlane', 'project_export'] },
  ],
  nodes: [
    { kind: 'text_prompt', category: 'input_asset', category_label: '输入与素材', label_zh: '文本提示词', icon_key: 'text-prompt', description: '提示词', inputs: [], outputs: [{ port_id: 'text', label: '文本输出', data_type: 'TEXT' }], params_schema: { required: ['text'] }, default_params: { text: '', negative_prompt: '' } },
    { kind: 'image_asset', category: 'input_asset', category_label: '输入与素材', label_zh: '图像素材', icon_key: 'image-asset', description: '参考图', inputs: [], outputs: [{ port_id: 'image', label: '图像输出', data_type: 'IMAGE' }], params_schema: {}, default_params: { asset_id: null, display_path: null } },
    { kind: 'video_asset', category: 'input_asset', category_label: '输入与素材', label_zh: '视频素材', icon_key: 'video-asset', description: '参考视频', inputs: [], outputs: [{ port_id: 'video', label: '视频输出', data_type: 'VIDEO' }], params_schema: {}, default_params: { asset_id: null, display_path: null } },
    { kind: 'audio_asset', category: 'input_asset', category_label: '输入与素材', label_zh: '音频素材', icon_key: 'audio-asset', description: '参考音频', inputs: [], outputs: [{ port_id: 'audio', label: '音频输出', data_type: 'AUDIO' }], params_schema: {}, default_params: { asset_id: null, display_path: null } },
    { kind: 'llm_generate', category: 'script_camera', category_label: '编剧与镜头', label_zh: '大模型编剧', icon_key: 'llm-generate', description: 'LLM', inputs: [{ port_id: 'prompt', label: '文本输入', data_type: 'TEXT' }, { port_id: 'reference_image', label: '参考图', data_type: 'IMAGE' }], outputs: [{ port_id: 'text', label: '生成文本', data_type: 'TEXT' }], params_schema: {}, default_params: { system_prompt: '', prompt: '', model: '', temperature: 0.7, max_tokens: 1024 } },
    { kind: 'shot_frame', category: 'script_camera', category_label: '编剧与镜头', label_zh: '分镜镜头卡', icon_key: 'shot-frame', description: '分镜', inputs: [{ port_id: 'script', label: '分镜文本', data_type: 'TEXT' }, { port_id: 'keyframe', label: '参考关键帧', data_type: 'IMAGE' }, { port_id: 'camera', label: '机位参数', data_type: 'TEXT' }], outputs: [{ port_id: 'shot_spec', label: '镜头规格', data_type: 'TEXT' }, { port_id: 'keyframe', label: '关键帧', data_type: 'IMAGE' }], params_schema: {}, default_params: { shot_code: 'SC01_SH001', shot_size: 'medium', duration_sec: 3.0, aspect_ratio: '16:9' } },
    { kind: 'camera_radar', category: 'script_camera', category_label: '编剧与镜头', label_zh: '机位雷达', icon_key: 'camera-radar', description: '机位', inputs: [{ port_id: 'context', label: '镜头上下文', data_type: 'TEXT' }], outputs: [{ port_id: 'camera_prompt', label: '机位描述', data_type: 'TEXT' }], params_schema: {}, default_params: { focal_length_mm: 35, movement: 'static', azimuth_deg: 0, elevation_deg: 0 } },
    { kind: 'image_generate', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: 'AI 图像生成', icon_key: 'image-generate', description: '生图', inputs: [{ port_id: 'prompt', label: '提示词', data_type: 'TEXT' }, { port_id: 'reference_image', label: '参考图', data_type: 'IMAGE' }], outputs: [{ port_id: 'image', label: '生成图像', data_type: 'IMAGE' }], params_schema: {}, default_params: { provider_id: '', model: '', prompt: '', aspect_ratio: '16:9', resolution_type: '2k', bucket: '02_references' } },
    { kind: 'video_i2v', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: 'AI 图生视频', icon_key: 'video-i2v', description: '图生视频', inputs: [{ port_id: 'image', label: '首帧图像', data_type: 'IMAGE' }, { port_id: 'prompt', label: '运镜提示词', data_type: 'TEXT' }], outputs: [{ port_id: 'video', label: '生成视频', data_type: 'VIDEO' }], params_schema: {}, default_params: { provider_id: '', model: '', prompt: '', duration_sec: 5, aspect_ratio: '16:9', bucket: '04_clips' } },
    { kind: 'audio_tts', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: '语音合成 / 样片音轨', icon_key: 'audio-tts', description: '语音合成', inputs: [{ port_id: 'text', label: '台词文本', data_type: 'TEXT' }], outputs: [{ port_id: 'audio', label: '合成音频', data_type: 'AUDIO' }], params_schema: {}, default_params: { text: '', voice: 'default', speed: 1.0, bucket: '03_animatic' } },
    { kind: 'workflow_tool', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: '工作流工具节点', icon_key: 'workflow-tool', description: '外部工作流', inputs: [{ port_id: 'prompt', label: '文本参数', data_type: 'TEXT' }, { port_id: 'image', label: '图像输入', data_type: 'IMAGE' }, { port_id: 'video', label: '视频输入', data_type: 'VIDEO' }, { port_id: 'latent', label: '潜空间输入', data_type: 'LATENT' }], outputs: [{ port_id: 'image', label: '图像输出', data_type: 'IMAGE' }, { port_id: 'video', label: '视频输出', data_type: 'VIDEO' }, { port_id: 'text', label: '元数据输出', data_type: 'TEXT' }], params_schema: { required: ['workflow_id'] }, default_params: { workflow_id: '', platform: 'local_workflow', prompt_graph: {}, parameters: {}, bucket: '02_references' } },
    { kind: 'gate', category: 'review_control', category_label: '审批与控流', label_zh: '门禁审批节点', icon_key: 'gate', description: '审批门禁', inputs: [{ port_id: 'in', label: '条件输入', data_type: 'CONDITION' }], outputs: [{ port_id: 'true', label: '通过分支', data_type: 'CONDITION' }, { port_id: 'false', label: '驳回分支', data_type: 'CONDITION' }], params_schema: {}, default_params: { decision_type: 'boolean', require_human_review: true, options: [], threshold: 70.0 } },
    { kind: 'contact_sheet', category: 'review_control', category_label: '审批与控流', label_zh: '分镜联系表', icon_key: 'contact-sheet', description: '印样', inputs: [{ port_id: 'images', label: '图像输入', data_type: 'IMAGE' }], outputs: [{ port_id: 'sheet', label: '联系表图像', data_type: 'IMAGE' }, { port_id: 'manifest', label: '审阅清单', data_type: 'TEXT' }], params_schema: {}, default_params: { columns: 3, title: 'contact_sheet', bucket: '02_references' } },
    { kind: 'scene_swimlane', category: 'group_export', category_label: '编组与落盘', label_zh: '场次泳道编组', icon_key: 'scene-swimlane', description: '泳道', inputs: [{ port_id: 'in', label: '编组输入', data_type: 'TEXT' }], outputs: [{ port_id: 'out', label: '编组输出', data_type: 'TEXT' }], params_schema: {}, default_params: { scene_code: 'SC01', label: '场次 01', member_ids: [] } },
    { kind: 'project_export', category: 'group_export', category_label: '编组与落盘', label_zh: '项目落盘导出', icon_key: 'project-export', description: '导出', inputs: [{ port_id: 'video', label: '视频输入', data_type: 'VIDEO' }, { port_id: 'image', label: '图像输入', data_type: 'IMAGE' }, { port_id: 'audio', label: '音频输入', data_type: 'AUDIO' }, { port_id: 'text', label: '清单输入', data_type: 'TEXT' }], outputs: [{ port_id: 'export_manifest', label: '导出回执', data_type: 'TEXT' }], params_schema: {}, default_params: { bucket: '05_exports', export_name: 'canvas_export', episode_code: null } },
  ],
};

// 轻量真实 DOM 宿主：支持属性、dataset、classList、HTML 片段解析、事件冒泡、querySelector/All、焦点
function createDomHost(fetchImpl) {
  const storageMap = new Map();
  const localStorage = {
    getItem: (k) => (storageMap.has(String(k)) ? storageMap.get(String(k)) : null),
    setItem: (k, v) => { storageMap.set(String(k), String(v)); },
    removeItem: (k) => { storageMap.delete(String(k)); },
    clear: () => { storageMap.clear(); },
  };

  class MiniEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = init.bubbles !== false;
      this.cancelable = init.cancelable !== false;
      this.defaultPrevented = false;
      this._stopped = false;
      this.target = null;
      this.currentTarget = null;
      Object.assign(this, init);
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this._stopped = true; }
  }

  function attrToDatasetKey(attr) {
    return attr.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
  }

  function datasetKeyToAttr(key) {
    return `data-${key.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`;
  }

  class MiniElement {
    constructor(tagName, ownerDocument) {
      this.nodeType = 1;
      this.tagName = String(tagName || 'div').toUpperCase();
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this.attributes = new Map();
      this.style = {};
      this.listeners = new Map();
      this.hidden = false;
      this.disabled = false;
      this.value = '';
      this.checked = false;
      this.type = '';
      this.id = '';
      this._textContent = '';
      this._innerHTML = '';
      this.offsetWidth = 256;
      this.offsetHeight = 180;
      const self = this;
      this.classList = {
        _set() { return new Set(String(self.attributes.get('class') || '').split(/\s+/).filter(Boolean)); },
        _save(s) { self.attributes.set('class', Array.from(s).join(' ')); },
        add(...cls) { const s = this._set(); cls.forEach((c) => c && s.add(c)); this._save(s); },
        remove(...cls) { const s = this._set(); cls.forEach((c) => s.delete(c)); this._save(s); },
        toggle(c, force) {
          const s = this._set();
          const has = s.has(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) s.add(c); else s.delete(c);
          this._save(s);
          return next;
        },
        contains(c) { return this._set().has(c); },
      };
      this.dataset = new Proxy({}, {
        get(_, prop) {
          return self.attributes.get(datasetKeyToAttr(String(prop)));
        },
        set(_, prop, val) {
          self.attributes.set(datasetKeyToAttr(String(prop)), String(val));
          return true;
        },
      });
    }
    get className() { return this.attributes.get('class') || ''; }
    set className(val) { this.attributes.set('class', String(val || '')); }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.body || cur === this.ownerDocument.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get textContent() {
      if (this.children.length) {
        return this.children.map((c) => c.textContent).join('') || this._textContent;
      }
      return this._textContent;
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? '');
      this._innerHTML = this._textContent;
    }
    get innerHTML() { return this._innerHTML; }
    set innerHTML(html) {
      this._innerHTML = String(html ?? '');
      this.children = [];
      parseHtmlInto(this, this._innerHTML, this.ownerDocument);
    }
    setAttribute(name, value) {
      const k = String(name).toLowerCase();
      const v = String(value ?? '');
      this.attributes.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'value') this.value = v;
      if (k === 'type') this.type = v;
      if (k === 'disabled') this.disabled = true;
      if (k === 'checked') this.checked = true;
      if (k === 'hidden') this.hidden = true;
    }
    getAttribute(name) {
      const k = String(name).toLowerCase();
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const ev = event instanceof MiniEvent ? event : new MiniEvent(event.type || 'event', event);
      ev.target = ev.target || this;
      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        const fns = cur.listeners.get(ev.type) || [];
        for (const fn of [...fns]) fn.call(cur, ev);
        if (ev._stopped || !ev.bubbles) break;
        cur = cur.parentNode;
      }
      if (!ev._stopped && ev.bubbles && this.ownerDocument._win) {
        const wFns = this.ownerDocument._win._listeners.get(ev.type) || [];
        ev.currentTarget = this.ownerDocument._win;
        for (const fn of [...wFns]) fn.call(this.ownerDocument._win, ev);
      }
      return !ev.defaultPrevented;
    }
    focus() { this.ownerDocument.activeElement = this; }
    click() { this.dispatchEvent(new MiniEvent('click', { bubbles: true })); }
    getBoundingClientRect() {
      const left = Number.parseFloat(this.style.left) || 0;
      const top = Number.parseFloat(this.style.top) || 0;
      return { left, top, width: this.offsetWidth, height: this.offsetHeight, right: left + this.offsetWidth, bottom: top + this.offsetHeight };
    }
    matches(selector) {
      return selector.split(',').some((part) => matchSingleSelector(this, part.trim()));
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => {
        for (const ch of el.children) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  function matchSingleSelector(el, sel) {
    if (!sel) return false;
    // 简化支持：tag, #id, .class, [attr], [attr="val"] 以及空格后代组合
    const parts = sel.split(/\s+/).filter(Boolean);
    const leaf = parts[parts.length - 1];
    if (!matchAtom(el, leaf)) return false;
    if (parts.length === 1) return true;
    let anc = el.parentNode;
    let idx = parts.length - 2;
    while (anc && idx >= 0) {
      if (matchAtom(anc, parts[idx])) idx -= 1;
      anc = anc.parentNode;
    }
    return idx < 0;
  }

  function matchAtom(el, atom) {
    let rem = atom;
    const tagMatch = rem.match(/^([a-zA-Z0-9_-]+)/);
    if (tagMatch) {
      if (el.tagName !== tagMatch[1].toUpperCase()) return false;
      rem = rem.slice(tagMatch[1].length);
    }
    const idMatches = [...rem.matchAll(/#([a-zA-Z0-9_-]+)/g)];
    for (const m of idMatches) {
      if (el.id !== m[1]) return false;
    }
    const clsMatches = [...rem.matchAll(/\.([a-zA-Z0-9_-]+)/g)];
    for (const m of clsMatches) {
      if (!el.classList.contains(m[1])) return false;
    }
    const attrMatches = [...rem.matchAll(/\[([a-zA-Z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)];
    for (const m of attrMatches) {
      const key = m[1].toLowerCase();
      const expected = m[2] ?? m[3] ?? m[4];
      const actual = el.getAttribute(key);
      if (actual === null) return false;
      if (expected !== undefined && actual !== expected) return false;
    }
    return true;
  }

  const VOID_TAGS = new Set(['input', 'img', 'br', 'hr', 'meta', 'link', 'circle', 'line', 'path']);

  function parseHtmlInto(root, html, doc) {
    const stack = [root];
    const tokenRe = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)([^>]*?)(\/?)>|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(html)) !== null) {
      const parent = stack[stack.length - 1];
      if (m[1]) {
        const closeTag = m[1].toUpperCase();
        for (let i = stack.length - 1; i > 0; i -= 1) {
          if (stack[i].tagName === closeTag) {
            stack.length = i;
            break;
          }
        }
      } else if (m[2]) {
        const tag = m[2].toLowerCase();
        const el = new MiniElement(tag, doc);
        const attrStr = m[3] || '';
        const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrStr)) !== null) {
          const val = am[2] ?? am[3] ?? am[4] ?? '';
          el.setAttribute(am[1], val);
        }
        parent.appendChild(el);
        if (!m[4] && !VOID_TAGS.has(tag)) stack.push(el);
      } else if (m[5]) {
        const txt = m[5];
        if (txt.trim()) {
          parent._textContent = (parent._textContent || '') + txt;
        }
      }
    }
  }

  const document = {
    readyState: 'complete',
    activeElement: null,
    documentElement: null,
    body: null,
    _win: null,
    createElement(tag) { return new MiniElement(tag, document); },
    getElementById(id) { return document.body.querySelector(`#${id}`); },
    querySelector(sel) { return document.body.querySelector(sel); },
    querySelectorAll(sel) { return document.body.querySelectorAll(sel); },
    addEventListener() {},
  };
  document.documentElement = new MiniElement('html', document);
  document.body = new MiniElement('body', document);
  document.documentElement.appendChild(document.body);

  // 搭建 storyboard.html?view=canvas 画布工作台真实 DOM 结构
  document.body.innerHTML = `
    <div id="canvasWorkspaceStage" class="canvas-workspace-stage">
      <h2 id="workspaceCanvasTitle">测试画布</h2>
      <span id="workspaceCanvasIdTag">cv-test</span>
      <span id="workspaceCanvasVersion">v1</span>
      <span id="workspaceCanvasSaveState" data-save-status="clean">已同步</span>
      <span id="workspaceCanvasZoomLabel">100%</span>
      <button id="btnOpenCanvasNodeMenu" type="button">添加节点</button>
      <button id="btnSaveCanvasTopology" type="button">保存拓扑</button>
      <button id="btnCanvasZoomReset" type="button">100%</button>
      <button id="btnExportCanvasGodmap" type="button">导出</button>
      <div id="canvasWorkspaceBanner" hidden></div>
      <div id="canvasTopologyContainer">
        <div id="canvasTopologyStage">
          <div id="canvasTopologyViewport">
            <svg id="canvasTopologyWiresSvg"></svg>
            <div id="canvasTopologyNodesLayer"></div>
          </div>
          <div id="canvasMarqueeRect" hidden></div>
        </div>
      </div>
    </div>
  `;

  const winListeners = new Map();
  const windowObj = {
    document,
    localStorage,
    location: { origin: 'http://127.0.0.1:2077', search: '?view=canvas&project_id=prj-demo' },
    URL,
    URLSearchParams,
    AbortController,
    CSS: { escape: (s) => String(s) },
    Element: MiniElement,
    CustomEvent: class CustomEvent extends MiniEvent {
      constructor(type, init = {}) { super(type, init); this.detail = init.detail; }
    },
    _listeners: winListeners,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const fns = winListeners.get(ev.type) || [];
      for (const fn of [...fns]) fn.call(windowObj, ev);
    },
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
    console,
  };
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;
  document._win = windowObj;

  const ctx = vm.createContext(windowObj);
  const scripts = [
    'web/js/modules/canvas-gate-node.js',
    'web/js/modules/canvas-node-cards.js',
    'web/js/modules/canvas-node-menu.js',
    'web/js/modules/canvas-workspace/shared.js',
    'web/js/modules/canvas-workspace/catalog-load.js',
    'web/js/modules/canvas-workspace/wiring.js',
    'web/js/modules/canvas-workspace/port-order.js',
    'web/js/modules/canvas-workspace/persistence-jobs.js',
    'web/js/modules/canvas-workspace/render.js',
    'web/js/modules/canvas-workspace/interactions.js',
    'web/js/modules/canvas-workspace/integrations.js',
    'web/js/modules/canvas-workspace.js',
  ];
  for (const rel of scripts) {
    const code = readFileSync(path.join(ROOT, rel), 'utf-8');
    vm.runInContext(code, ctx, { filename: rel });
  }

  return { window: windowObj, document, MiniEvent, localStorage };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return JSON.parse(JSON.stringify(body)); },
  };
}

test('AC1 + AC2：拉取 15 节点目录、渲染 5 大类卡片、Tab 菜单搜索/Top10/选中自动右连，且素材选择器走 /api/asset-registry/assets', async () => {
  const requests = [];
  const host = createDomHost(async (url, init = {}) => {
    const u = String(url);
    requests.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (u.endsWith('/api/canvases/node-catalog')) return jsonResponse(CATALOG_FIXTURE);
    if (u.includes('/api/asset-registry/assets')) {
      return jsonResponse({
        assets: [
          { asset_id: 'ast-img-1', kind: 'image', title: '角色定妆照.png', preview_url: '/media/hero.png' },
          { asset_id: 'ast-vid-1', kind: 'video', title: '样片.mp4', preview_url: '/media/clip.mp4' },
        ],
      });
    }
    if (u.includes('/api/canvases/cv-100')) {
      return jsonResponse({ canvas_id: 'cv-100', project_id: 'prj-demo', version: 2, nodes: [], connections: [] });
    }
    return jsonResponse({}, 404);
  });

  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-100', { id: 'cv-100', project_id: 'prj-demo' });

  // 验证调用了官方目录与真实资产注册表端点（绝不调用 404 的 /api/assets 根路径）
  assert.ok(requests.some((r) => r.url.endsWith('/api/canvases/node-catalog')));
  assert.ok(requests.some((r) => r.url.includes('/api/asset-registry/assets?project_id=prj-demo')));
  assert.equal(engine.catalog.total, 15);

  // 按 Tab 弹出节点创建菜单，验证搜索过滤 + 回车创建首项
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Tab' }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(host.window.GWCanvasNodeMenu.isOpen(), true);

  const searchInput = host.document.querySelector('[data-node-menu-search]');
  assert.ok(searchInput, '应渲染顶部实时搜索框');
  searchInput.value = 'text_prompt';
  searchInput.dispatchEvent(new host.MiniEvent('input'));
  searchInput.dispatchEvent(new host.MiniEvent('keydown', { key: 'Enter' }));

  assert.equal(host.window.GWCanvasNodeMenu.isOpen(), false);
  assert.equal(engine.nodes.length, 1);
  assert.equal(engine.nodes[0].kind, 'text_prompt');
  assert.equal(engine.selectedNodeId, engine.nodes[0].entity_id);

  // 验证 Top 10 本地频次持久化：text_prompt 排第 1
  const top10 = host.window.GWCanvasNodeMenu.getTopNodes(engine.catalog, 10);
  assert.equal(top10[0].kind, 'text_prompt');
  assert.equal(top10[0].usage_count, 1);

  // 已有选中节点时，再次创建兼容节点（llm_generate）应置于右侧安全位并自动连线 TEXT->TEXT
  const created = engine.createNodeFromCatalog('llm_generate', { sourceNode: engine.nodes[0] });
  assert.ok(created);
  assert.ok(created.position.x > engine.nodes[0].position.x + 250, '新节点应放置在选中节点右侧等距安全位');
  assert.equal(engine.connections.length, 1);
  assert.equal(engine.connections[0].from_node, engine.nodes[0].entity_id);
  assert.equal(engine.connections[0].to_node, created.entity_id);
  assert.equal(engine.connections[0].data_type, 'TEXT');

  // 渲染其余全部 13 类节点，验证 15 种节点全部可无报错渲染并具备专用控件
  const remainingKinds = CATALOG_FIXTURE.nodes.map((n) => n.kind).filter((k) => k !== 'text_prompt' && k !== 'llm_generate');
  for (const kind of remainingKinds) {
    engine.createNodeFromCatalog(kind, { worldPos: { x: 100, y: 100 } });
  }
  assert.equal(engine.nodes.length, 15);
  assert.ok(host.document.querySelector('[data-radar-embed="true"]'), '机位雷达节点应包含雷达嵌入块');
  assert.ok(host.document.querySelector('.gw-canvas-gate-pill'), '门禁节点应包含 SYSTEM 1 门禁块');
  assert.ok(host.document.querySelector('.gw-canvas-sheet-grid'), '分镜联系表节点应包含印样网格块');
});

test('AC3：防遮挡最小间距、多端口放大连线、Delete 删除、Ctrl+G 打组与 Shift+G 解组', async () => {
  const host = createDomHost(async (url) => {
    const u = String(url);
    if (u.endsWith('/api/canvases/node-catalog')) return jsonResponse(CATALOG_FIXTURE);
    if (u.includes('/api/asset-registry/assets')) return jsonResponse({ assets: [] });
    if (u.includes('/api/canvases/cv-200')) {
      return jsonResponse({ canvas_id: 'cv-200', project_id: 'prj-demo', version: 1, nodes: [], connections: [] });
    }
    return jsonResponse({}, 404);
  });

  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-200', { id: 'cv-200', project_id: 'prj-demo' });

  // 在相同坐标连续创建两个节点，防遮挡算法必须自动推开并保持 >= minNodeGap
  const n1 = engine.createNodeFromCatalog('shot_frame', { worldPos: { x: 100, y: 100 } });
  const n2 = engine.createNodeFromCatalog('image_generate', { worldPos: { x: 100, y: 100 } });
  const b1 = engine.getNodeBox(n1);
  const b2 = engine.getNodeBox(n2);
  const separatedX = (b2.x >= b1.x + b1.width + engine.minNodeGap) || (b1.x >= b2.x + b2.width + engine.minNodeGap);
  const separatedY = (b2.y >= b1.y + b1.height + engine.minNodeGap) || (b1.y >= b2.y + b2.height + engine.minNodeGap);
  assert.ok(separatedX || separatedY, '防遮挡算法应自动推开重叠节点');

  // Shift + 右键从多输出节点（shot_frame: 2 outputs）拖线至多输入节点（image_generate: 2 inputs）
  const n1El = host.document.querySelector(`[data-node-id="${n1.entity_id}"]`);
  n1El.dispatchEvent(new host.MiniEvent('mousedown', { shiftKey: true, button: 2, clientX: 200, clientY: 160 }));
  const outPicker = host.document.querySelector('[data-port-picker="out"]');
  assert.ok(outPicker, '多输出端口卡片触发 Shift 拖线应立即弹出放大版输出端口选择器');
  // 选择第 2 输出口 keyframe (IMAGE)
  outPicker.querySelectorAll('[data-pick-port-idx]')[1].click();

  // 悬停进入目标多输入卡片（image_generate），应弹出放大版输入端口选择器并高亮第 2 输入口（右键）
  engine.handleWiringHoverTarget(n2, 420, 160);
  const inPicker = host.document.querySelector('[data-port-picker="in"]');
  assert.ok(inPicker, '多输入端口目标卡片应弹出放大版输入端口选择器');
  const inBtns = inPicker.querySelectorAll('[data-pick-port-idx]');
  assert.equal(inBtns[1].classList.contains('is-highlighted'), true, 'Shift+右键应默认高亮第 2 输入口');
  inBtns[1].click();

  assert.equal(engine.connections.length, 1);
  assert.equal(engine.connections[0].from_port, 'keyframe');
  assert.equal(engine.connections[0].to_port, 'reference_image');

  // Ctrl+G 打组生成 scene_swimlane，Shift+G 解组保留成员
  engine.selectedNodeIds = new Set([n1.entity_id, n2.entity_id]);
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'g', ctrlKey: true }));
  const swimlane = engine.nodes.find((n) => n.kind === 'scene_swimlane');
  assert.ok(swimlane, 'Ctrl+G 应创建 scene_swimlane 分组节点');
  assert.deepEqual(Array.from(swimlane.params.member_ids).sort(), [n1.entity_id, n2.entity_id].sort());

  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'G', shiftKey: true }));
  assert.equal(engine.nodes.some((n) => n.kind === 'scene_swimlane'), false, 'Shift+G 应解除分组');
  assert.equal(engine.nodes.length, 2, '解组应保留原成员节点');

  // Delete 删除选中节点并级联清理连线
  engine.selectSingleNode(n1.entity_id);
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Delete' }));
  assert.equal(engine.nodes.length, 1);
  assert.equal(engine.connections.length, 0);
});

test('AC1 + GW-DoD 异步与 CAS：409 冲突不丢编辑、dirty 态试跑先保存再 202 轮询、防重入、切换画布丢弃旧轮询回包', async () => {
  let patchCalls = 0;
  let taskCalls = 0;
  let pollCalls = 0;
  let forceConflict = true;
  const savedBodies = [];
  const taskBodies = [];

  const host = createDomHost(async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (u.endsWith('/api/canvases/node-catalog')) return jsonResponse(CATALOG_FIXTURE);
    if (u.includes('/api/asset-registry/assets')) {
      return jsonResponse({
        assets: [{ asset_id: 'ast-gen-99', kind: 'image', title: '生成关键帧.png', preview_url: '/media/gen99.png' }],
      });
    }
    if (method === 'GET' && u.includes('/api/canvases/cv-300')) {
      return jsonResponse({ canvas_id: 'cv-300', project_id: 'prj-demo', version: 3, nodes: [], connections: [] });
    }
    if (method === 'GET' && u.includes('/api/canvases/cv-301')) {
      return jsonResponse({ canvas_id: 'cv-301', project_id: 'prj-demo', version: 1, nodes: [], connections: [] });
    }
    if (method === 'PATCH' && u.includes('/api/canvases/cv-300')) {
      patchCalls += 1;
      const body = JSON.parse(init.body);
      savedBodies.push(body);
      if (forceConflict) {
        return jsonResponse({ detail: { code: 'CANVAS_VERSION_CONFLICT', message: '画布版本已过期' } }, 409);
      }
      return jsonResponse({ canvas: { canvas_id: 'cv-300', version: body.expected_version + 1 } }, 200);
    }
    if (method === 'POST' && u.includes('/api/canvases/cv-300/tasks')) {
      taskCalls += 1;
      taskBodies.push(JSON.parse(init.body));
      await new Promise((r) => setTimeout(r, 30));
      return jsonResponse({
        job_id: 'job-768-01',
        state: 'accepted',
        poll_hint: '/api/jobs/job-768-01',
        canvas_id: 'cv-300',
      }, 202);
    }
    if (method === 'GET' && u.includes('/api/jobs/job-768-01')) {
      pollCalls += 1;
      return jsonResponse({
        job_id: 'job-768-01',
        state: 'completed',
        poll_hint: null,
        canvas_id: 'cv-300',
        node_states: {
          [engine.nodes[0]?.entity_id]: {
            state: 'completed',
            output: { asset_id: 'ast-gen-99', preview_url: '/media/gen99.png' },
            output_asset_ids: ['ast-gen-99'],
          },
        },
        output_asset_ids: ['ast-gen-99'],
      }, 200);
    }
    return jsonResponse({}, 404);
  });

  const engine = host.window.CanvasWorkspaceEngine;
  engine.pollIntervalMs = 20;
  await engine.loadAndRenderCanvas('cv-300', { id: 'cv-300', project_id: 'prj-demo' });

  const imgGen = engine.createNodeFromCatalog('image_generate', { worldPos: { x: 120, y: 100 } });
  assert.equal(engine.isDirty, true);

  // 1) dirty 态触发试跑，遇 409 冲突必须中止提交且不丢失节点
  await engine.runNode(imgGen, 'single');
  assert.equal(patchCalls, 1);
  assert.equal(taskCalls, 0, '保存遇 409 时必须中止 /tasks 提交');
  assert.equal(engine.saveStatus, 'conflict');
  assert.equal(engine.nodes.length, 1, '409 冲突不得丢失当前本地编辑');
  // 校验 PATCH 载荷严格符合 Pydantic extra="forbid" + strict integer
  assert.deepEqual(Array.from(Object.keys(savedBodies[0])).sort(), ['connections', 'expected_version', 'nodes', 'viewport']);
  assert.equal(Number.isInteger(savedBodies[0].expected_version), true);

  // 2) 放行保存后再次并发双击试跑：应自动 CAS 保存并防重入只发 1 次 POST /tasks
  forceConflict = false;
  await Promise.all([engine.runNode(imgGen, 'single'), engine.runNode(imgGen, 'single')]);
  assert.equal(taskCalls, 1, '运行中防重入锁应阻止重复派发');
  assert.deepEqual(Array.from(Object.keys(taskBodies[0])).sort(), ['entry_nodes', 'expected_version', 'inputs', 'run_mode']);
  assert.equal(taskBodies[0].expected_version, 4, '自动保存递增版本后应用新版本号提交任务');

  // 等待轮询终态并验证卡片预览刷新
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(pollCalls >= 1);
  assert.equal(engine.nodeRuntimeStates.get(imgGen.entity_id)?.state, 'completed');
  assert.equal(imgGen.refs.asset_id, 'ast-gen-99');

  // 3) 切换画布时清空旧轮询器并忽略跨画布回包
  engine.startJobPolling('cv-300', 'job-stale', '/api/jobs/job-768-01', [imgGen.entity_id]);
  assert.equal(engine.activeJobPolls.size, 1);
  await engine.loadAndRenderCanvas('cv-301', { id: 'cv-301', project_id: 'prj-demo' });
  assert.equal(engine.activeJobPolls.size, 0, '切换画布应立即取消旧画布轮询');
});

test('QIN-768 审核回归：storyboard.html 仅单次加载 gw-native-select 且端口放大器/SVG 连线执行 HTML 转义', async () => {
  const html = readFileSync(path.join(ROOT, 'web/pages/storyboard.html'), 'utf-8');
  const jsMatches = html.match(/<script[^>]+src="[^"]*gw-native-select\.js[^"]*"[^>]*>/g) || [];
  const cssMatches = html.match(/<link[^>]+href="[^"]*gw-native-select\.css[^"]*"[^>]*>/g) || [];
  assert.equal(jsMatches.length, 1, 'storyboard.html 必须仅引用 1 次 gw-native-select.js，避免双实例与双 MutationObserver');
  assert.equal(cssMatches.length, 1, 'storyboard.html 必须仅引用 1 次 gw-native-select.css');
  assert.ok(
    html.indexOf('gw-native-select.js') < html.indexOf('canvas-node-cards.js'),
    'gw-native-select.js 必须早于 canvas-node-cards.js 加载'
  );

  // 验证 showPortPicker 与 renderWires 的 HTML/属性转义
  const host = createDomHost(async (url) => {
    if (url.includes('/api/canvases/node-catalog')) return jsonResponse(CATALOG_FIXTURE);
    if (url.includes('/api/asset-registry/assets')) return jsonResponse({ items: [] });
    if (url.includes('/api/canvases/cv-xss')) {
      return jsonResponse({
        canvas: { id: 'cv-xss', project_id: 'prj-demo', title: '转义测试', version: 1 },
        nodes: [],
        connections: [],
      });
    }
    return jsonResponse({}, 404);
  });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-xss', { id: 'cv-xss', project_id: 'prj-demo' });

  const maliciousNode = {
    entity_id: 'n-"xss"',
    title: '<img src=x onerror=alert(1)>',
    position: { x: 10, y: 20 },
    in_ports: [{ port_id: 'p<1>', name: '<b>输入</b>', data_type: 'TEXT"onmouseover=1' }],
    out_ports: [{ port_id: 'o<1>', name: '输出', data_type: 'TEXT' }],
  };
  engine.showPortPicker('in', maliciousNode, maliciousNode.in_ports, 0, 100, 100, () => {});
  assert.ok(engine.portPickerEl, '应生成多端口放大器');
  assert.ok(!engine.portPickerEl.innerHTML.includes('<img src=x'), '端口放大器标题必须转义 HTML 标签');
  assert.ok(engine.portPickerEl.innerHTML.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!engine.portPickerEl.innerHTML.includes('<b>输入</b>'), '端口名必须转义 HTML 标签');

  engine.nodes = [
    maliciousNode,
    { entity_id: 'n-2', title: '目标', position: { x: 320, y: 20 }, in_ports: [{ port_id: 'in', data_type: 'TEXT' }], out_ports: [] },
  ];
  engine.connections = [
    { connection_id: 'c"bad"', from_node: 'n-"xss"', from_port: 'o<1>', to_node: 'n-2', to_port: 'in', data_type: 'TEXT' },
  ];
  engine.renderWires();
  assert.ok(engine.wiresSvgEl.innerHTML.includes('data-wire-from="n-&quot;xss&quot;"'), 'SVG data-wire-from 必须转义双引号');
  assert.ok(engine.wiresSvgEl.innerHTML.includes('data-connection-id="c&quot;bad&quot;"'), 'SVG data-connection-id 必须转义双引号');
});
