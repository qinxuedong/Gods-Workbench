/**  * Copyright 2026 qinxuedong (Gods-Workbench Authors)  * SPDX-License-Identifier: FSL-1.1-Apache-2.0  *  * Licensed under the Functional Source License, Version 1.1, Apache 2.0  * Future License (the "License"); you may not use this file except in  * compliance with the License. You may obtain a copy of the License at  *     https://fsl.software/  *  * Unless required by applicable law or agreed to in writing, software  * distributed under the License is distributed on an "AS IS" BASIS,  * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.  * See the License for the specific language governing permissions and  * limitations under the License.  */  /**
 * QIN-780 画布交互补丁测试：Tab 节点菜单根因回归、端口圆点直拖连线、点击连线选中/删除、界面提示一致。
 * 复用 QIN-768 的迷你 DOM 宿主，补充 :not() 选择器、contains 与 getComputedStyle 以加载真实 shortcuts.js。
 */ import assert from 'node:assert/strict';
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
    { kind: 'llm_generate', category: 'script_camera', category_label: '编剧与镜头', label_zh: '大模型编剧', icon_key: 'llm-generate', description: 'LLM', inputs: [{ port_id: 'prompt', label: '文本输入', data_type: 'TEXT' }, { port_id: 'reference_image', label: '参考图', data_type: 'IMAGE', max_connections: null }], outputs: [{ port_id: 'text', label: '生成文本', data_type: 'TEXT' }], params_schema: {}, default_params: { system_prompt: '', prompt: '', model: '', temperature: 0.7, max_tokens: 1024 } },
    { kind: 'shot_frame', category: 'script_camera', category_label: '编剧与镜头', label_zh: '分镜镜头卡', icon_key: 'shot-frame', description: '分镜', inputs: [{ port_id: 'script', label: '分镜文本', data_type: 'TEXT' }, { port_id: 'keyframe', label: '参考关键帧', data_type: 'IMAGE' }, { port_id: 'camera', label: '机位参数', data_type: 'TEXT' }], outputs: [{ port_id: 'shot_spec', label: '镜头规格', data_type: 'TEXT' }, { port_id: 'keyframe', label: '关键帧', data_type: 'IMAGE' }], params_schema: {}, default_params: { shot_code: 'SC01_SH001', shot_size: 'medium', duration_sec: 3.0, aspect_ratio: '16:9' } },
    { kind: 'camera_radar', category: 'script_camera', category_label: '编剧与镜头', label_zh: '机位雷达', icon_key: 'camera-radar', description: '机位', inputs: [{ port_id: 'context', label: '镜头上下文', data_type: 'TEXT' }], outputs: [{ port_id: 'camera_prompt', label: '机位描述', data_type: 'TEXT' }], params_schema: {}, default_params: { focal_length_mm: 35, movement: 'static', azimuth_deg: 0, elevation_deg: 0 } },
    { kind: 'image_generate', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: 'AI 图像生成', icon_key: 'image-generate', description: '生图', inputs: [{ port_id: 'prompt', label: '提示词', data_type: 'TEXT' }, { port_id: 'reference_image', label: '参考图', data_type: 'IMAGE', max_connections: null }], outputs: [{ port_id: 'image', label: '生成图像', data_type: 'IMAGE' }], params_schema: {}, default_params: { provider_id: '', model: '', prompt: '', aspect_ratio: '16:9', resolution_type: '2k', bucket: '02_references' } },
    { kind: 'video_i2v', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: 'AI 图生视频', icon_key: 'video-i2v', description: '图生视频', inputs: [{ port_id: 'image', label: '首帧图像', data_type: 'IMAGE' }, { port_id: 'prompt', label: '运镜提示词', data_type: 'TEXT' }], outputs: [{ port_id: 'video', label: '生成视频', data_type: 'VIDEO' }], params_schema: {}, default_params: { provider_id: '', model: '', prompt: '', duration_sec: 5, aspect_ratio: '16:9', bucket: '04_clips' } },
    { kind: 'audio_tts', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: '语音合成 / 样片音轨', icon_key: 'audio-tts', description: '语音合成', inputs: [{ port_id: 'text', label: '台词文本', data_type: 'TEXT' }], outputs: [{ port_id: 'audio', label: '合成音频', data_type: 'AUDIO' }], params_schema: {}, default_params: { text: '', voice: 'default', speed: 1.0, bucket: '03_animatic' } },
    { kind: 'workflow_tool', category: 'ai_generate', category_label: 'AI 多模态生成', label_zh: '工作流工具节点', icon_key: 'workflow-tool', description: '外部工作流', inputs: [{ port_id: 'prompt', label: '文本参数', data_type: 'TEXT' }, { port_id: 'image', label: '图像输入', data_type: 'IMAGE' }, { port_id: 'video', label: '视频输入', data_type: 'VIDEO' }, { port_id: 'latent', label: '潜空间输入', data_type: 'LATENT' }], outputs: [{ port_id: 'image', label: '图像输出', data_type: 'IMAGE' }, { port_id: 'video', label: '视频输出', data_type: 'VIDEO' }, { port_id: 'text', label: '元数据输出', data_type: 'TEXT' }], params_schema: { required: ['workflow_id'] }, default_params: { workflow_id: '', platform: 'local_workflow', prompt_graph: {}, parameters: {}, bucket: '02_references' } },
    { kind: 'gate', category: 'review_control', category_label: '审批与控流', label_zh: '门禁审批节点', icon_key: 'gate', description: '审批门禁', inputs: [{ port_id: 'in', label: '条件输入', data_type: 'CONDITION' }], outputs: [{ port_id: 'true', label: '通过分支', data_type: 'CONDITION' }, { port_id: 'false', label: '驳回分支', data_type: 'CONDITION' }], params_schema: {}, default_params: { decision_type: 'boolean', require_human_review: true, options: [], threshold: 70.0 } },
    { kind: 'contact_sheet', category: 'review_control', category_label: '审批与控流', label_zh: '分镜联系表', icon_key: 'contact-sheet', description: '印样', inputs: [{ port_id: 'images', label: '图像输入', data_type: 'IMAGE', max_connections: null }], outputs: [{ port_id: 'sheet', label: '联系表图像', data_type: 'IMAGE' }, { port_id: 'manifest', label: '审阅清单', data_type: 'TEXT' }], params_schema: {}, default_params: { columns: 3, title: 'contact_sheet', bucket: '02_references' } },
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
    insertBefore(newNode, refNode) {
      if (!refNode) return this.appendChild(newNode);
      const idx = this.children.indexOf(refNode);
      if (idx < 0) return this.appendChild(newNode);
      if (newNode.parentNode) newNode.parentNode.removeChild(newNode);
      newNode.parentNode = this;
      this.children.splice(idx, 0, newNode);
      return newNode;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }
    addEventListener(type, fn, options) {
      const capture = options === true || options?.capture === true;
      if (capture) {
        if (!this.captureListeners) this.captureListeners = new Map();
        if (!this.captureListeners.has(type)) this.captureListeners.set(type, []);
        this.captureListeners.get(type).push(fn);
        return;
      }
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(event) {
      const ev = event instanceof MiniEvent ? event : new MiniEvent(event.type || 'event', event);
      ev.target = ev.target || this;
      // 浏览器捕获阶段：document 捕获监听先于目标/冒泡执行（返修：外部点击关闭顺序弹层）
      const docCapture = this.ownerDocument?._captureListeners?.get(ev.type) || [];
      for (const fn of [...docCapture]) {
        if (ev._stopped) break;
        ev.currentTarget = this.ownerDocument;
        fn.call(this.ownerDocument, ev);
      }
      let cur = this;
      while (cur && !ev._stopped) {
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
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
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
    const notMatches = [...rem.matchAll(/:not\(([^)]+)\)/g)];
    for (const m of notMatches) {
      if (matchAtom(el, m[1])) return false;
      rem = rem.replace(m[0], '');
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
    _listeners: new Map(),
    _captureListeners: new Map(),
    createElement(tag) { return new MiniElement(tag, document); },
    getElementById(id) { return document.body.querySelector(`#${id}`); },
    querySelector(sel) { return document.body.querySelector(sel); },
    querySelectorAll(sel) { return document.body.querySelectorAll(sel); },
    addEventListener(type, fn, options) {
      const capture = options === true || options?.capture === true;
      const map = capture ? this._captureListeners : this._listeners;
      if (!map.has(type)) map.set(type, []);
      map.get(type).push(fn);
    },
    removeEventListener(type, fn, options) {
      const capture = options === true || options?.capture === true;
      const map = capture ? this._captureListeners : this._listeners;
      if (!map.has(type)) return;
      map.set(type, map.get(type).filter((item) => item !== fn));
    },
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
      <button id="btnCanvasWorkspaceHelp" type="button" aria-expanded="false" aria-controls="canvasWorkspaceHelpPanel">操作提示</button>
      <button id="btnExportCanvasGodmap" type="button">导出</button>
      <input id="probeInput" type="text" />
      <div id="canvasWorkspaceBanner" hidden></div>
      <div id="canvasTopologyContainer">
        <div id="canvasTopologyStage">
          <div id="canvasTopologyViewport">
            <svg id="canvasTopologyWiresSvg"></svg>
            <div id="canvasTopologyNodesLayer"></div>
          </div>
          <div id="canvasMarqueeRect" hidden></div>
        </div>
        <div id="canvasWorkspaceInlineHint" data-canvas-hint="true">拖端口圆点连线（文本默认 1 条） · 多图端口点数字调序 · Shift+长按拖线 · 点击连线选中/删除 · Space 拖动画布 · F 聚焦选中卡片 · Tab/右键新建节点</div>
        <div id="canvasWorkspaceHelpPanel" hidden>
          <div class="gw-canvas-help-title">画布工作台操作提示</div>
          <ul class="gw-canvas-help-list">
            <li>拖端口圆点连线：输出端口拖到输入端口，或输入端口反向拖到输出端口；文本默认 1 条，多图端口可多条</li>
            <li>多图顺序：端口数量数字可点击，按住列表项上下拖动调整，连线序号同步</li>
            <li>点击连线可选中，再点中点 × 删除，或按 Delete 删除；Esc 取消</li>
            <li>Shift + 长按左键/右键：从卡片整卡拖线</li>
            <li>Tab 或右键画布空白：新建节点</li>
            <li>Ctrl+G 打组 / Shift+G 解组</li>
            <li>Delete 删除选中项 · Ctrl+S 保存 · Space 抓手拖动或中键平移 · F 聚焦选中卡片 · 滚轮缩放</li>
          </ul>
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
    getComputedStyle: (el) => ({ display: el?.style?.display || 'block', visibility: el?.style?.visibility || 'visible' }),
    Element: MiniElement,
    CustomEvent: class CustomEvent extends MiniEvent {
      constructor(type, init = {}) { super(type, init); this.detail = init.detail; }
    },
    _listeners: winListeners,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      if (!winListeners.has(type)) return;
      winListeners.set(type, winListeners.get(type).filter((fnItem) => fnItem !== fn));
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

  return { window: windowObj, document, MiniEvent, localStorage, ctx };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() { return JSON.parse(JSON.stringify(body)); },
  };
}
 const TOPOLOGY_BASE = {
  canvas_id: 'cv-780',
  project_id: 'prj-demo',
  version: 2,
  nodes: [
    { entity_id: 'nd-prompt', kind: 'text_prompt', position: { x: 100, y: 120 } },
    { entity_id: 'nd-imagegen', kind: 'image_generate', position: { x: 620, y: 120 } },
    { entity_id: 'nd-imageasset', kind: 'image_asset', position: { x: 100, y: 420 } },
  ],
  connections: [
    { connection_id: 'conn-1', from: 'nd-prompt', to: 'nd-imagegen', from_port: 'text', to_port: 'prompt', data_type: 'TEXT' },
    { connection_id: 'conn-2', from: 'nd-imageasset', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
  ],
};

function createCanvasHost(options = {}) {
  const patches = [];
  const topology = options.topology || TOPOLOGY_BASE;
  const host = createDomHost(async (url, init = {}) => {
    const u = String(url);
    const method = String(init.method || 'GET').toUpperCase();
    if (u.endsWith('/api/canvases/node-catalog')) return jsonResponse(CATALOG_FIXTURE);
    if (u.includes('/api/asset-registry/assets')) return jsonResponse({ assets: [] });
    if (u.includes('/api/canvases/cv-780')) {
      if (method === 'PATCH') {
        const body = JSON.parse(init.body);
        patches.push(body);
        return jsonResponse({ canvas: { canvas_id: 'cv-780', version: (Number(body.expected_version) || 1) + 1 } });
      }
      return jsonResponse(JSON.parse(JSON.stringify(topology)));
    }
    return jsonResponse({}, 404);
  });
  host.patches = patches;
  return host;
}

test('AC1：Tab 打开节点菜单与输入框让位；已关闭的隐藏弹窗不再被 shortcuts 当作打开焦点域吞掉 Tab', async () => {
  const host = createCanvasHost({ topology: { ...TOPOLOGY_BASE, connections: [] } });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;

  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Tab' }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(host.window.GWCanvasNodeMenu.isOpen(), true, '焦点在 body 时按 Tab 应打开节点创建菜单');

  const backdrop = host.document.getElementById('gwCanvasNodeMenuBackdrop');
  assert.ok(backdrop, 'Tab 打开菜单后应生成菜单背景层');
  host.window.GWCanvasNodeMenu.close();
  assert.equal(host.window.GWCanvasNodeMenu.isOpen(), false);
  // Mini DOM 的 hidden 为普通属性，补写 hidden 特性以对齐真实浏览器中 hidden 属性与特性同步的状态
  if (backdrop.hidden) backdrop.setAttribute('hidden', '');

  const probeInput = host.document.getElementById('probeInput');
  host.document.activeElement = probeInput;
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Tab' }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(host.window.GWCanvasNodeMenu.isOpen(), false, '焦点在输入框时 Tab 应让位给原生输入控件');
  host.document.activeElement = host.document.body;

  // 加载真实 shortcuts.js，验证 Tab 根因：隐藏外层背景的 role=dialog 面板不再被当作打开表面
  const shortcutsCode = readFileSync(path.join(ROOT, 'web/js/modules/shortcuts.js'), 'utf-8');
  vm.runInContext(shortcutsCode, host.ctx, { filename: 'web/js/modules/shortcuts.js' });
  const shortcuts = host.window.WorkbenchShortcuts;
  assert.ok(shortcuts && typeof shortcuts.handleKeydown === 'function');

  const makeTabEvent = () => {
    const ev = {
      key: 'Tab', target: host.document.body, defaultPrevented: false, stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopImmediatePropagation() { this.stopped = true; },
    };
    return ev;
  };

  // 菜单已关闭（背景 hidden + hidden 特性），面板仍在 DOM 中：Tab 不应被 shortcuts 拦截
  const closedEv = makeTabEvent();
  assert.equal(shortcuts.trapTab(closedEv), false, '隐藏弹窗面板不应被识别为打开焦点域');
  shortcuts.handleKeydown(closedEv);
  assert.equal(closedEv.defaultPrevented, false, '关闭菜单后 Tab 不应被 shortcuts preventDefault');
  assert.equal(closedEv.stopped, false, '关闭菜单后 Tab 不应被 shortcuts stopImmediatePropagation');

  // 菜单打开时：面板可见，Tab 仍应被限制在弹窗内（防止过度放宽）
  host.document.activeElement = host.document.body;
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Tab' }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(host.window.GWCanvasNodeMenu.isOpen(), true);
  backdrop.hidden = false;
  backdrop.attributes.delete('hidden');
  const openEv = makeTabEvent();
  assert.equal(shortcuts.trapTab(openEv), true, '可见的节点创建弹窗仍应困住 Tab 焦点');
  assert.equal(openEv.defaultPrevented, true);
  assert.equal(openEv.stopped, true);
  const trapPanel = backdrop.querySelector('.gw-canvas-node-menu-panel');
  assert.ok(trapPanel.contains(host.document.activeElement), 'Tab 应将焦点留在弹窗内部可聚焦控件上');
  assert.notEqual(host.document.activeElement, host.document.body, 'Tab 不应把焦点放回弹窗外的主体');
});

test('AC2：端口圆点直拖连线（输出→输入、输入→输出反向、类型不兼容提示、Esc/落空取消、落盘与 Shift 拖线回归）', async () => {
  const host = createCanvasHost({ topology: { ...TOPOLOGY_BASE, connections: [] } });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;

  const nodeEl = (id) => host.document.querySelector(`[data-node-id="${id}"]`);
  const portEl = (nodeId, type, portId) => nodeEl(nodeId).querySelector(`.port-item[data-port-type="${type}"][data-port-id="${portId}"]`);
  const fire = (el, type, init = {}) => el.dispatchEvent(new host.MiniEvent(type, { bubbles: true, ...init }));
  // 真实端口圆点几何：stage 在 (0,0)，圆点 9×9，中心为世界坐标；连线端点必须落在圆点中心而非卡片边框
  host.document.getElementById('canvasTopologyStage').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 });
  const pinDot = (nodeId, type, portId, cx, cy) => {
    const dot = portEl(nodeId, type, portId).querySelector('.port-dot');
    dot.getBoundingClientRect = () => ({ left: cx - 4.5, top: cy - 4.5, right: cx + 4.5, bottom: cy + 4.5, width: 9, height: 9 });
  };
  pinDot('nd-prompt', 'out', 'text', 380.5, 209);
  pinDot('nd-imagegen', 'in', 'prompt', 655.5, 209);
  pinDot('nd-imagegen', 'in', 'reference_image', 655.5, 235);
  pinDot('nd-imageasset', 'out', 'image', 380.5, 489);

  // 1) 正向：按住输出端口圆点拖到输入端口松手
  fire(portEl('nd-prompt', 'out', 'text'), 'mousedown', { button: 0, clientX: 300, clientY: 170 });
  assert.equal(engine.wiringState?.mode, 'port');
  assert.equal(engine.isDraggingNode, false, '端口按下不得触发节点拖拽');
  assert.equal(engine.isMarquee, false, '端口按下不得触发画布框选');
  assert.ok(host.document.querySelector('.gw-canvas-wire-preview'), '拖端口时应出现连线预览虚线');
  assert.equal(portEl('nd-imagegen', 'in', 'prompt').classList.contains('is-port-drop-candidate'), true, '兼容输入端口应高亮为可落点');
  assert.equal(portEl('nd-imagegen', 'in', 'reference_image').classList.contains('is-port-drop-candidate'), false, '类型不兼容端口不应高亮');
  assert.equal(portEl('nd-prompt', 'out', 'text').classList.contains('is-port-wiring-source'), true, '源端口应有拖线标记');
  // 真机回归：拖动手柄进入多输入目标卡片时，不得再触发 Shift 模式的多端口放大选择器拦截落点
  fire(nodeEl('nd-imagegen'), 'mouseenter');
  assert.equal(host.document.querySelector('[data-port-picker="in"]'), null, '端口拖线不得弹出多端口放大选择器');
  assert.equal(engine.wiringState?.mode, 'port', '进入目标卡片后仍保持端口拖线模式');

  const targetPort = portEl('nd-imagegen', 'in', 'prompt');
  fire(targetPort, 'mousemove', { clientX: 620, clientY: 170 });
  assert.equal(targetPort.classList.contains('is-port-drop-target'), true, '悬停兼容端口应高亮为可落点');
  fire(targetPort, 'mouseup', { button: 0, clientX: 620, clientY: 170 });
  assert.equal(engine.wiringState, null, '松手后应清空拖线状态');
  assert.equal(engine.connections.length, 1, '输出端口拖到输入端口应创建连线');
  assert.equal(engine.connections[0].from_node, 'nd-prompt');
  assert.equal(engine.connections[0].from_port, 'text');
  assert.equal(engine.connections[0].to_node, 'nd-imagegen');
  assert.equal(engine.connections[0].to_port, 'prompt');
  assert.equal(engine.isDirty, true, '连线后应置 dirty');
  const wireNums = host.document.querySelector('.wire-group .canvas-topology-wire-hit').getAttribute('d').match(/-?\d+(?:\.\d+)?/g).map(Number);
  assert.ok(Math.abs(wireNums[0] - 380.5) < 0.2 && Math.abs(wireNums[1] - 209) < 0.2, '连线起点必须落在输出端口圆点中心，而不是卡片边框');
  assert.ok(Math.abs(wireNums[wireNums.length - 2] - 655.5) < 0.2 && Math.abs(wireNums[wireNums.length - 1] - 209) < 0.2, '连线终点必须落在输入端口圆点中心，而不是卡片边框');
  assert.equal(host.document.querySelector('.gw-canvas-wire-preview'), null, '落线后不得残留预览');
  assert.equal(host.document.querySelectorAll('.port-item.is-port-wiring-source').length, 0, '落线后应清理端口高亮');

  // 2) 反向：按住输入端口圆点拖到输出端口松手
  fire(portEl('nd-imagegen', 'in', 'reference_image'), 'mousedown', { button: 0, clientX: 620, clientY: 192 });
  assert.equal(engine.wiringState?.mode, 'port');
  assert.equal(engine.wiringState.sourceDirection, 'in');
  const outPort = portEl('nd-imageasset', 'out', 'image');
  assert.equal(outPort.classList.contains('is-port-drop-candidate'), true, '反向拖线时兼容输出端口应高亮');
  fire(outPort, 'mouseup', { button: 0, clientX: 356, clientY: 464 });
  assert.equal(engine.connections.length, 2, '输入端口反向拖到输出端口应创建连线');
  assert.equal(engine.connections[1].from_node, 'nd-imageasset');
  assert.equal(engine.connections[1].from_port, 'image');
  assert.equal(engine.connections[1].to_node, 'nd-imagegen');
  assert.equal(engine.connections[1].to_port, 'reference_image');

  // 3) 类型不兼容：TEXT 输出口拖到 IMAGE 输入口，不建线并给出可见提示
  fire(portEl('nd-prompt', 'out', 'text'), 'mousedown', { button: 0, clientX: 300, clientY: 170 });
  const incompatible = portEl('nd-imagegen', 'in', 'reference_image');
  fire(incompatible, 'mousemove', { clientX: 620, clientY: 192 });
  assert.equal(incompatible.classList.contains('is-port-drop-incompatible'), true, '不兼容目标端口应标记为不可落');
  fire(incompatible, 'mouseup', { button: 0, clientX: 620, clientY: 192 });
  assert.equal(engine.connections.length, 2, '类型不兼容不得建线');
  const notice = host.document.querySelector('[data-canvas-notice]');
  assert.ok(notice, '类型不兼容应有一次性可见提示');
  assert.equal(notice.hidden, false);
  assert.match(notice.textContent, /端口类型不兼容/);

  // 4) Esc 取消拖线
  fire(portEl('nd-prompt', 'out', 'text'), 'mousedown', { button: 0, clientX: 300, clientY: 170 });
  assert.ok(engine.wiringState);
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(engine.wiringState, null, 'Esc 应取消端口拖线');
  assert.equal(host.document.querySelector('.gw-canvas-wire-preview'), null, 'Esc 取消后不得残留预览');
  assert.equal(engine.connections.length, 2);

  // 5) 落空取消
  fire(portEl('nd-prompt', 'out', 'text'), 'mousedown', { button: 0, clientX: 300, clientY: 170 });
  host.document.getElementById('canvasTopologyStage').dispatchEvent(new host.MiniEvent('mouseup', { button: 0, clientX: 900, clientY: 700 }));
  assert.equal(engine.wiringState, null, '落空松手应取消拖线');
  assert.equal(engine.connections.length, 2, '落空不得建线');

  // 6) 保存拓扑落盘载荷包含新连线（CAS expected_version 来自服务端 v2）
  const saveRes = await engine.saveTopology();
  assert.equal(saveRes.ok, true);
  assert.equal(host.patches.length, 1);
  assert.equal(host.patches[0].expected_version, 2);
  assert.equal(host.patches[0].connections.length, 2);
  assert.equal(engine.saveStatus, 'clean');

  // 7) 既有 Shift 整卡拖线入口保持可用
  fire(nodeEl('nd-prompt'), 'mousedown', { button: 0, shiftKey: true, clientX: 200, clientY: 170 });
  assert.equal(engine.wiringState?.mode, 'shift', 'Shift+左键仍应进入整卡拖线模式');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(engine.wiringState, null);
});

test('AC3：点击连线选中并显示删除按钮，点击 × 或 Delete 删除，点击空白/Esc 取消，删线后保存无残留', async () => {
  const host = createCanvasHost();
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;

  const wireGroups = () => host.document.querySelectorAll('.wire-group');
  const firstHit = () => wireGroups()[0].querySelector('.canvas-topology-wire-hit');
  assert.equal(wireGroups().length, 2);
  // 未选中任何连线：所有连线保持明显透明度，不应呈现高亮态
  wireGroups().forEach((g) => {
    assert.equal(g.querySelector('.canvas-topology-wire-base').getAttribute('stroke-opacity'), '0.38', '默认未选中连线应带透明度');
    assert.equal(g.classList.contains('is-selected'), false);
  });
  const hitPath = firstHit();
  assert.ok(hitPath, '每条连线应带透明命中路径');
  assert.equal(hitPath.getAttribute('stroke-width'), '14');
  assert.equal(hitPath.getAttribute('pointer-events'), 'stroke');

  // 点击连线 mousedown 不得穿透到画布空白框选
  hitPath.dispatchEvent(new host.MiniEvent('mousedown', { bubbles: true, button: 0, clientX: 400, clientY: 170 }));
  assert.equal(engine.isMarquee, false, '点击连线不得触发画布空白框选');
  assert.equal(engine.selectedConnectionId, null, 'mousedown 阶段尚未选中连线');

  // click 选中第一条连线
  hitPath.dispatchEvent(new host.MiniEvent('click', { bubbles: true }));
  assert.equal(engine.selectedConnectionId, 'conn-1');
  const selectedGroup = host.document.querySelector('.wire-group.is-selected');
  assert.ok(selectedGroup, '选中的连线应加 is-selected 高亮');
  assert.equal(selectedGroup.getAttribute('data-connection-id'), 'conn-1');
  const selectedBase = selectedGroup.querySelector('.canvas-topology-wire-base');
  assert.equal(selectedBase.getAttribute('stroke-opacity'), '1', '选中的连线应完全不透明（高亮）');
  assert.equal(selectedBase.getAttribute('stroke-width'), '3.2', '选中的连线应加粗高亮');
  assert.ok(selectedGroup.querySelectorAll('.canvas-topology-wire-flow').length > 0, '选中的连线应带流动高亮');
  const otherGroup = wireGroups().find((g) => g.getAttribute('data-connection-id') === 'conn-2');
  assert.ok(otherGroup);
  assert.equal(otherGroup.querySelector('.canvas-topology-wire-base').getAttribute('stroke-opacity'), '0.14', '未选中的连线应进一步弱化');
  const deleteBtn = host.document.querySelector('[data-wire-delete-id]');
  assert.ok(deleteBtn, '选中连线后应显示中点删除按钮');
  assert.equal(deleteBtn.getAttribute('data-wire-delete-id'), 'conn-1');

  // 点击 × 删除第一条连线
  deleteBtn.dispatchEvent(new host.MiniEvent('click', { bubbles: true }));
  assert.equal(engine.connections.length, 1, '点击删除按钮应删除对应连线');
  assert.equal(engine.connections[0].connection_id, 'conn-2');
  assert.equal(engine.selectedConnectionId, null);
  assert.equal(host.document.querySelector('.gw-canvas-wire-delete'), null);
  assert.equal(engine.isDirty, true);
  assert.equal(wireGroups().length, 1, '删除后重绘不得残留孤立连线节点');

  // 点击剩余连线后按 Delete 删除
  wireGroups()[0].querySelector('.canvas-topology-wire-hit').dispatchEvent(new host.MiniEvent('click', { bubbles: true }));
  assert.equal(engine.selectedConnectionId, 'conn-2');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Delete' }));
  assert.equal(engine.connections.length, 0, '选中连线后按 Delete 应删除连线');
  assert.equal(wireGroups().length, 0);
  assert.equal(host.document.querySelector('.canvas-topology-wire-hit'), null, '删除后不得残留孤立 SVG 路径');

  // 保存载荷确认连线已删除
  const saveRes = await engine.saveTopology();
  assert.equal(saveRes.ok, true);
  assert.equal(host.patches.length, 1);
  assert.equal(host.patches[0].connections.length, 0);

  // Esc 取消连线选中 & 点击空白清除选中
  const created = engine.addConnection('nd-prompt', 'text', 'nd-imagegen', 'prompt', 'TEXT');
  assert.ok(created);
  host.document.querySelector('.wire-group .canvas-topology-wire-hit').dispatchEvent(new host.MiniEvent('click', { bubbles: true }));
  assert.ok(engine.selectedConnectionId);
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(engine.selectedConnectionId, null, 'Esc 应取消连线选中');
  assert.equal(host.document.querySelector('.wire-group.is-selected'), null);

  host.document.querySelector('.wire-group .canvas-topology-wire-hit').dispatchEvent(new host.MiniEvent('click', { bubbles: true }));
  assert.ok(engine.selectedConnectionId);
  host.document.getElementById('canvasTopologyStage').dispatchEvent(new host.MiniEvent('mousedown', { bubbles: true, button: 0, clientX: 900, clientY: 700 }));
  assert.equal(engine.selectedConnectionId, null, '点击画布空白应取消连线选中');
  host.document.getElementById('canvasTopologyStage').dispatchEvent(new host.MiniEvent('mouseup', { bubbles: true, button: 0 }));
  assert.equal(engine.connections.length, 1, '取消选中不应改动连线');
});

test('AC4：界面操作提示与快捷键文档/i18n 文案与实际操作一致', async () => {
  const host = createCanvasHost({ topology: { ...TOPOLOGY_BASE, connections: [] } });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;

  const inlineHint = host.document.getElementById('canvasWorkspaceInlineHint');
  assert.ok(inlineHint, '画布舞台应有常驻操作提示');
  assert.match(inlineHint.textContent, /拖端口圆点连线/);
  assert.match(inlineHint.textContent, /点击连线/);
  assert.equal(inlineHint.textContent.includes('右下端口拖线'), false);

  const helpBtn = host.document.getElementById('btnCanvasWorkspaceHelp');
  const helpPanel = host.document.getElementById('canvasWorkspaceHelpPanel');
  assert.ok(helpBtn && helpPanel);
  assert.equal(helpPanel.hidden, true, '操作提示面板默认收起');
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'false');
  helpBtn.click();
  assert.equal(helpPanel.hidden, false, '点击「操作提示」应展开面板');
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'true');
  const helpText = helpPanel.textContent;
  for (const needle of ['拖端口圆点', 'Shift', '点击连线', 'Tab', 'Space', 'F', '多图顺序', '中键', '滚轮', 'Delete', 'Ctrl+G', 'Shift+G', 'Ctrl+S']) {
    assert.ok(helpText.includes(needle), `操作提示面板应包含：${needle}`);
  }
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(helpPanel.hidden, true, 'Esc 应收起操作提示面板');
  assert.equal(helpBtn.getAttribute('aria-expanded'), 'false');

  const html = readFileSync(path.join(ROOT, 'web/pages/storyboard.html'), 'utf-8');
  assert.ok(html.includes('id="btnCanvasWorkspaceHelp"'));
  assert.ok(html.includes('id="canvasWorkspaceInlineHint"'));
  assert.ok(html.includes('id="canvasWorkspaceHelpPanel"'));
  assert.equal(html.includes('右下端口拖线'), false, '界面不得再出现与实现不符的旧提示文案');

  const guide = readFileSync(path.join(ROOT, 'docs/guides/KEYBOARD-SHORTCUTS.md'), 'utf-8');
  assert.match(guide, /端口圆点\/端口行拖动/);
  assert.match(guide, /单击连线/);
  assert.match(guide, /Space/);
  assert.match(guide, /聚焦/);
  assert.match(guide, /多图顺序/);

  let dict = null;
  const fakeWindow = { StudioI18n: { register(d) { dict = d; } } };
  vm.runInNewContext(readFileSync(path.join(ROOT, 'web/js/modules/i18n/canvas.js'), 'utf-8'), { window: fakeWindow });
  assert.ok(dict && dict['canvas.hint']);
  assert.match(dict['canvas.hint'].zh, /拖端口圆点连线/);
  assert.match(dict['canvas.hint'].zh, /Space/);
  assert.equal(dict['canvas.hint'].zh.includes('右下端口拖线'), false);
});

test('AC6：Space 抓手持平移画布（含卡片/端口上放行）与 F 聚焦放大选中卡片', async () => {
  const host = createCanvasHost({ topology: { ...TOPOLOGY_BASE, connections: [] } });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;
  const stage = host.document.getElementById('canvasTopologyStage');
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 });
  const nodeEl = (id) => host.document.querySelector(`[data-node-id="${id}"]`);
  const fire = (el, type, init = {}) => el.dispatchEvent(new host.MiniEvent(type, { bubbles: true, ...init }));

  // 1) Space 按住：光标进入抓手态；焦点在交互控件上不抢键
  const helpBtn = host.document.getElementById('btnCanvasWorkspaceHelp');
  host.document.activeElement = helpBtn;
  const spaceOnButton = new host.MiniEvent('keydown', { key: ' ', code: 'Space' });
  host.window.dispatchEvent(spaceOnButton);
  assert.equal(engine.spaceHeld, false, '焦点在按钮上按 Space 不应进入抓手模式');
  assert.equal(spaceOnButton.defaultPrevented, false, '焦点在按钮上按 Space 不应阻止原生行为');

  host.document.activeElement = host.document.body;
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: ' ', code: 'Space' }));
  assert.equal(engine.spaceHeld, true);
  assert.equal(stage.classList.contains('is-space-pan'), true, 'Space 按住时舞台应带抓手光标类');

  // 在卡片上按住左键拖拽：必须转为平移，不得拖动卡片或框选
  const beforeX = engine.panX;
  const beforeY = engine.panY;
  fire(nodeEl('nd-imagegen'), 'mousedown', { button: 0, clientX: 500, clientY: 400 });
  assert.equal(engine.isPanning, true, 'Space+左键在卡片上应开始平移');
  assert.equal(engine.isDraggingNode, false, 'Space+左键不得触发卡片拖拽');
  assert.equal(engine.isMarquee, false, 'Space+左键不得触发框选');
  host.window.dispatchEvent(new host.MiniEvent('mousemove', { clientX: 560, clientY: 430 }));
  assert.equal(engine.panX, beforeX + 60, '水平平移量应跟随指针');
  assert.equal(engine.panY, beforeY + 30, '垂直平移量应跟随指针');
  host.window.dispatchEvent(new host.MiniEvent('mouseup', { button: 0, clientX: 560, clientY: 430 }));
  assert.equal(engine.isPanning, false);
  host.window.dispatchEvent(new host.MiniEvent('keyup', { key: ' ', code: 'Space' }));
  assert.equal(engine.spaceHeld, false);
  assert.equal(stage.classList.contains('is-space-pan'), false, '松开 Space 应恢复原光标');

  // 在端口圆点上按住 Space 同样放行为平移而非拖线
  const portEl = nodeEl('nd-prompt').querySelector('.port-item[data-port-type="out"][data-port-id="text"]');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: ' ', code: 'Space' }));
  fire(portEl, 'mousedown', { button: 0, clientX: 320, clientY: 170 });
  assert.equal(engine.isPanning, true, 'Space+左键在端口圆点上应平移画布');
  assert.equal(engine.wiringState, null, 'Space 平移不得启动端口拖线');
  host.window.dispatchEvent(new host.MiniEvent('mouseup', { button: 0 }));
  host.window.dispatchEvent(new host.MiniEvent('keyup', { key: ' ', code: 'Space' }));

  // 2) 中键平移保持可用
  const midBefore = engine.panX;
  fire(stage, 'mousedown', { button: 1, clientX: 400, clientY: 300 });
  assert.equal(engine.isPanning, true);
  host.window.dispatchEvent(new host.MiniEvent('mousemove', { clientX: 450, clientY: 300 }));
  assert.equal(engine.panX, midBefore + 50, '中键平移回归保持可用');
  host.window.dispatchEvent(new host.MiniEvent('mouseup', { button: 1 }));

  // 3) F 聚焦：未选中不改视口；选中后放大 >=150% 并居中该卡片
  engine.panX = 0;
  engine.panY = 0;
  engine.zoom = 1;
  engine.applyViewportTransform();
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'f' }));
  assert.equal(engine.zoom, 1, '未选中卡片时 F 不改变视口');

  engine.selectSingleNode('nd-imagegen');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'f' }));
  assert.ok(engine.zoom >= 1.5, 'F 聚焦后缩放应不小于 150%');
  assert.equal(engine.zoomLabelEl.textContent, `${Math.round(engine.zoom * 100)}%`, '缩放标签应同步');
  const box = engine.getNodeBox(engine.nodes.find((n) => n.entity_id === 'nd-imagegen'));
  const expectedPanX = Math.round(500 - (box.x + box.width / 2) * engine.zoom);
  const expectedPanY = Math.round(400 - (box.y + box.height / 2) * engine.zoom);
  assert.equal(engine.panX, expectedPanX, 'F 聚焦应水平居中选中卡片');
  assert.equal(engine.panY, expectedPanY, 'F 聚焦应垂直居中选中卡片');

  // 焦点在输入框内时 F 让位给文本输入
  const zoomBeforeInput = engine.zoom;
  host.document.activeElement = host.document.getElementById('probeInput');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'f' }));
  assert.equal(engine.zoom, zoomBeforeInput, '输入框聚焦时 F 不应触发画布聚焦');
  host.document.activeElement = host.document.body;

  // 4) 窗口失焦清理 Space 状态
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: ' ', code: 'Space' }));
  assert.equal(engine.spaceHeld, true);
  host.window.dispatchEvent(new host.MiniEvent('blur'));
  assert.equal(engine.spaceHeld, false, '窗口失焦应清理 Space 抓手持状态');
  assert.equal(stage.classList.contains('is-space-pan'), false);
});

test('AC7：输入端口容量（文本默认 1 条、参考图/联系表不限、单图端口 1 条、旧数据加载收敛）', async () => {
  const topology = {
    canvas_id: 'cv-780',
    project_id: 'prj-demo',
    version: 2,
    nodes: [
      { entity_id: 'nd-prompt', kind: 'text_prompt', title: '提示词A', position: { x: 100, y: 120 } },
      { entity_id: 'nd-prompt-2', kind: 'text_prompt', title: '提示词B', position: { x: 100, y: 260 } },
      { entity_id: 'nd-img-a', kind: 'image_asset', title: '图A', position: { x: 100, y: 420 } },
      { entity_id: 'nd-img-b', kind: 'image_asset', title: '图B', position: { x: 100, y: 560 } },
      { entity_id: 'nd-imagegen', kind: 'image_generate', title: '生图', position: { x: 620, y: 120 } },
      { entity_id: 'nd-video', kind: 'video_i2v', title: '图生视频', position: { x: 620, y: 420 } },
    ],
    connections: [],
  };
  const host = createCanvasHost({ topology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;
  const nodeEl = (id) => host.document.querySelector(`[data-node-id="${id}"]`);
  const portEl = (nodeId, type, portId) => nodeEl(nodeId).querySelector(`.port-item[data-port-type="${type}"][data-port-id="${portId}"]`);
  const fire = (el, type, init = {}) => el.dispatchEvent(new host.MiniEvent(type, { bubbles: true, ...init }));
  const notice = () => host.document.querySelector('[data-canvas-notice]');

  // 1) 第一条文本连线可正常落到「提示词」
  fire(portEl('nd-prompt', 'out', 'text'), 'mousedown', { button: 0, clientX: 300, clientY: 170 });
  const targetPrompt = portEl('nd-imagegen', 'in', 'prompt');
  fire(targetPrompt, 'mousemove', { clientX: 620, clientY: 170 });
  assert.equal(targetPrompt.classList.contains('is-port-drop-target'), true);
  fire(targetPrompt, 'mouseup', { button: 0, clientX: 620, clientY: 170 });
  assert.equal(engine.connections.length, 1, '提示词端口首条文本连线应成功');

  // 2) 第 2 条文本连线直接替换第 1 条（单口输入不拦截，保持仅 1 条）
  const firstTextId = engine.connections.find((c) => c.to_port === 'prompt')?.connection_id;
  fire(portEl('nd-prompt-2', 'out', 'text'), 'mousedown', { button: 0, clientX: 300, clientY: 310 });
  assert.equal(targetPrompt.classList.contains('is-port-drop-candidate'), true, '单口容量输入口仍可作为替换落点高亮');
  fire(targetPrompt, 'mousemove', { clientX: 620, clientY: 170 });
  assert.equal(targetPrompt.classList.contains('is-port-drop-target'), true, '单口输入第 2 条连接可落到原端口');
  fire(targetPrompt, 'mouseup', { button: 0, clientX: 620, clientY: 170 });
  const textConns = engine.connections.filter((c) => c.to_port === 'prompt');
  assert.equal(textConns.length, 1, '文本输入默认只保留 1 条连线');
  assert.equal(textConns[0].from_node, 'nd-prompt-2', '第 2 条文本连线应直接替换第 1 条');
  assert.notEqual(textConns[0].connection_id, firstTextId, '替换后原连线应被新连线取代');
  assert.match(notice().textContent, /已用新连线替换原连线/);
  const addedAgain = engine.addConnection('nd-prompt', 'text', 'nd-imagegen', 'prompt', 'TEXT');
  assert.ok(addedAgain, 'addConnection 同样执行单口替换');
  assert.equal(engine.connections.filter((c) => c.to_port === 'prompt').length, 1, '连续替换后仍只有 1 条文本连线');
  assert.equal(engine.connections.find((c) => c.to_port === 'prompt').from_node, 'nd-prompt');
  assert.equal(host.patches.length, 0, '替换发生在本地，不应产生保存请求');

  // 3) 参考图端口可接多张图，并出现数量徽标
  assert.ok(engine.addConnection('nd-img-a', 'image', 'nd-imagegen', 'reference_image', 'IMAGE'));
  assert.ok(engine.addConnection('nd-img-b', 'image', 'nd-imagegen', 'reference_image', 'IMAGE'));
  const refItem = portEl('nd-imagegen', 'in', 'reference_image');
  const refBadge = refItem.querySelector('.port-count-badge');
  assert.ok(refBadge, '多图端口连接 ≥2 条后应显示数量徽标');
  assert.equal(refBadge.textContent, '2');
  assert.equal(refBadge.dataset.portOrderTrigger, 'true');
  // 1 条连线的输入端口不显示数量徽标
  assert.equal(targetPrompt.querySelector('.port-count-badge'), null, '只有 1 条连线时默认不显示数量');

  // 4) 联系表图像输入不限；普通单图输入（首帧图像）第 2 条同样直接替换
  assert.ok(engine.addConnection('nd-img-a', 'image', 'nd-video', 'image', 'IMAGE'));
  const secondVideoImage = engine.addConnection('nd-img-b', 'image', 'nd-video', 'image', 'IMAGE');
  assert.ok(secondVideoImage, '首帧图像端口再次连接应直接替换');
  const videoImageConns = engine.connections.filter((c) => c.to_node === 'nd-video' && c.to_port === 'image');
  assert.equal(videoImageConns.length, 1, '首帧图像端口仍只保留 1 条连线');
  assert.equal(videoImageConns[0].from_node, 'nd-img-b', '第 2 条应替换首条连线');
  assert.match(notice().textContent, /首帧图像/);
  assert.match(notice().textContent, /已用新连线替换原连线/);
  assert.equal(engine.getInputPortCapacity(engine.nodes.find((n) => n.entity_id === 'nd-imagegen'), 'reference_image'), null);
  assert.equal(engine.getInputPortCapacity(engine.nodes.find((n) => n.entity_id === 'nd-video'), 'image'), 1);
  assert.equal(engine.getInputPortCapacity(engine.nodes.find((n) => n.entity_id === 'nd-imagegen'), 'prompt'), 1);

  // 5) 旧数据加载：文本端口多余连线自动移除并提示，多图端口连线保留
  const dirtyTopology = {
    ...topology,
    connections: [
      { connection_id: 'conn-t1', from: 'nd-prompt', to: 'nd-imagegen', from_port: 'text', to_port: 'prompt', data_type: 'TEXT' },
      { connection_id: 'conn-t2', from: 'nd-prompt-2', to: 'nd-imagegen', from_port: 'text', to_port: 'prompt', data_type: 'TEXT' },
      { connection_id: 'conn-i1', from: 'nd-img-a', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
      { connection_id: 'conn-i2', from: 'nd-img-b', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
    ],
  };
  const dirtyHost = createCanvasHost({ topology: dirtyTopology });
  const dirtyEngine = dirtyHost.window.CanvasWorkspaceEngine;
  await dirtyEngine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  assert.equal(dirtyEngine.connections.map((c) => c.connection_id).join(','), 'conn-t1,conn-i1,conn-i2', '加载旧数据应只保留文本端口首条连线，多图连线全保留');
  assert.equal(dirtyEngine.isDirty, true, '自动收敛旧数据后应标记待保存');
  const dirtyNotice = dirtyHost.document.querySelector('[data-canvas-notice]');
  assert.ok(dirtyNotice && !dirtyNotice.hidden);
  assert.match(dirtyNotice.textContent, /自动移除 1 条/);
});

test('AC8：多图数量徽标、连线序号、点击数量竖列拖动调序同步、删除顺延与顺序持久化', async () => {
  const topology = {
    canvas_id: 'cv-780',
    project_id: 'prj-demo',
    version: 2,
    nodes: [
      { entity_id: 'nd-prompt', kind: 'text_prompt', title: '提示词', position: { x: 100, y: 80 } },
      { entity_id: 'nd-img-a', kind: 'image_asset', title: '图A', position: { x: 100, y: 300 } },
      { entity_id: 'nd-img-b', kind: 'image_asset', title: '图B', position: { x: 100, y: 440 } },
      { entity_id: 'nd-img-c', kind: 'image_asset', title: '图C', position: { x: 100, y: 580 } },
      { entity_id: 'nd-imagegen', kind: 'image_generate', title: '生图', position: { x: 680, y: 300 } },
    ],
    connections: [
      { connection_id: 'conn-text', from: 'nd-prompt', to: 'nd-imagegen', from_port: 'text', to_port: 'prompt', data_type: 'TEXT' },
      { connection_id: 'conn-a', from: 'nd-img-a', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
      { connection_id: 'conn-b', from: 'nd-img-b', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
      { connection_id: 'conn-c', from: 'nd-img-c', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
    ],
  };
  const host = createCanvasHost({ topology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;
  const nodeEl = (id) => host.document.querySelector(`[data-node-id="${id}"]`);
  const portEl = (nodeId, type, portId) => nodeEl(nodeId).querySelector(`.port-item[data-port-type="${type}"][data-port-id="${portId}"]`);
  const wireOrderMap = () => {
    const map = {};
    host.document.querySelectorAll('.wire-group').forEach((g) => {
      const badge = g.querySelector('.gw-canvas-wire-order');
      map[g.getAttribute('data-connection-id')] = badge ? Number(badge.getAttribute('data-wire-order')) : null;
    });
    return map;
  };

  // 1) 多图端口数量徽标与连线上序号
  const refItem = portEl('nd-imagegen', 'in', 'reference_image');
  const badge = refItem.querySelector('.port-count-badge');
  assert.ok(badge, '3 张图时参考图端口后应显示数量');
  assert.equal(badge.textContent, '3');
  assert.equal(portEl('nd-imagegen', 'in', 'prompt').querySelector('.port-count-badge'), null, '单条输入端口不显示数量');
  assert.deepEqual(wireOrderMap(), {
    'conn-text': null,
    'conn-a': 1,
    'conn-b': 2,
    'conn-c': 3,
  }, '多图端口连线应按接入顺序显示 1/2/3 序号，单条文本连线不显示序号');

  // 2) 点击数量弹出竖列顺序列表
  badge.click();
  const popover = host.document.querySelector('.gw-canvas-port-order-popover');
  assert.ok(popover, '点击数量应弹出顺序列表');
  let rows = popover.querySelectorAll('.gw-canvas-port-order-item');
  assert.equal(rows.length, 3);
  assert.equal(rows.map((r) => r.getAttribute('data-order-key')).join('|'), 'conn-a|conn-b|conn-c');
  const sourceTitles = rows.map((r) => r.querySelector('.gw-canvas-port-order-source')._textContent || '');
  assert.ok(sourceTitles[0].includes('图A') && sourceTitles[1].includes('图B') && sourceTitles[2].includes('图C'), '列表应显示各图来源标题');
  assert.equal(rows.map((r) => r.getAttribute('data-order-index')).join(','), '1,2,3');
  // 模拟竖列几何（每行 40px 高）
  rows.forEach((row, idx) => {
    row.getBoundingClientRect = () => ({ left: 100, top: 100 + idx * 40, height: 36, width: 240, right: 340, bottom: 136 + idx * 40 });
  });

  // 3) 按住第 3 项向上拖到第 1 位：列表序号与连线序号同步
  engine.startPortOrderDrag({ button: 0, preventDefault() {}, stopPropagation() {} }, rows[2]);
  engine.handlePortOrderDragMove({ clientY: 90 });
  rows = popover.querySelectorAll('.gw-canvas-port-order-item');
  assert.equal(rows.map((r) => r.getAttribute('data-order-key')).join('|'), 'conn-c|conn-a|conn-b', '拖动后列表顺序应更新');
  assert.equal(rows.map((r) => r.querySelector('.gw-canvas-port-order-index').textContent).join(','), '1,2,3', '列表序号应重排为 1/2/3');
  assert.equal(engine.connections.map((c) => c.connection_id).join(','), 'conn-text,conn-c,conn-a,conn-b', '重排仅调整该端口组顺序，保留其他连线位置');
  assert.deepEqual(wireOrderMap(), {
    'conn-text': null,
    'conn-c': 1,
    'conn-a': 2,
    'conn-b': 3,
  }, '连线上的序号应随拖动即时同步');
  engine.finishPortOrderDrag();
  assert.equal(engine.isDirty, true, '调序后应标记 dirty');

  // 4) 保存拓扑后刷新页面保持新顺序
  const saveRes = await engine.saveTopology();
  assert.equal(saveRes.ok, true);
  assert.equal(host.patches[0].connections.map((c) => c.connection_id).join(','), 'conn-text,conn-c,conn-a,conn-b', '保存载荷应按调序后的 connections 顺序提交');
  const reloadTopology = { ...topology, connections: host.patches[0].connections };
  const reloadHost = createCanvasHost({ topology: reloadTopology });
  const reloadEngine = reloadHost.window.CanvasWorkspaceEngine;
  await reloadEngine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  assert.equal(reloadEngine.connections.map((c) => c.connection_id).join(','), 'conn-text,conn-c,conn-a,conn-b', '刷新后多图顺序应保持不变');
  const reloadOrder = {};
  reloadHost.document.querySelectorAll('.wire-group').forEach((g) => {
    const b = g.querySelector('.gw-canvas-wire-order');
    reloadOrder[g.getAttribute('data-connection-id')] = b ? Number(b.getAttribute('data-wire-order')) : null;
  });
  assert.deepEqual(reloadOrder, { 'conn-text': null, 'conn-c': 1, 'conn-a': 2, 'conn-b': 3 }, '刷新后连线序号应与保存顺序一致');

  // 5) 删除后自动顺延；剩余 1 条时数量徽标与连线序号消失
  engine.deleteConnectionByKey('conn-c');
  assert.deepEqual(wireOrderMap(), {
    'conn-text': null,
    'conn-a': 1,
    'conn-b': 2,
  }, '删除首张图后剩余连线应自动顺延为 1/2');
  assert.equal(portEl('nd-imagegen', 'in', 'reference_image').querySelector('.port-count-badge').textContent, '2');
  engine.deleteConnectionByKey('conn-a');
  assert.deepEqual(wireOrderMap(), {
    'conn-text': null,
    'conn-b': null,
  }, '只剩 1 张图时连线不再显示序号');
  assert.equal(portEl('nd-imagegen', 'in', 'reference_image').querySelector('.port-count-badge'), null, '只剩 1 张图时数量徽标应消失');

  // 6) Esc 关闭顺序列表
  engine.addConnection('nd-img-a', 'image', 'nd-imagegen', 'reference_image', 'IMAGE');
  portEl('nd-imagegen', 'in', 'reference_image').querySelector('.port-count-badge').click();
  assert.ok(host.document.querySelector('.gw-canvas-port-order-popover'));
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(host.document.querySelector('.gw-canvas-port-order-popover'), null, 'Esc 应关闭多图顺序弹层');
});

test('AC9：单输出 Shift 拖线直连对应输入、框选多图批量接入、顺序列表事件拖动生效', async () => {
  const topology = {
    canvas_id: 'cv-780',
    project_id: 'prj-demo',
    version: 2,
    nodes: [
      { entity_id: 'nd-prompt', kind: 'text_prompt', title: '提示词', position: { x: 80, y: 80 } },
      { entity_id: 'nd-img-a', kind: 'image_asset', title: '图A', position: { x: 80, y: 280 } },
      { entity_id: 'nd-img-b', kind: 'image_asset', title: '图B', position: { x: 80, y: 400 } },
      { entity_id: 'nd-img-c', kind: 'image_asset', title: '图C', position: { x: 80, y: 520 } },
      { entity_id: 'nd-imagegen', kind: 'image_generate', title: '生图', position: { x: 640, y: 220 } },
    ],
    connections: [],
  };
  const host = createCanvasHost({ topology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  host.document.activeElement = host.document.body;
  const nodeEl = (id) => host.document.querySelector(`[data-node-id="${id}"]`);
  const fire = (el, type, init = {}) => el.dispatchEvent(new host.MiniEvent(type, { bubbles: true, ...init }));
  const imagegenNode = engine.nodes.find((n) => n.entity_id === 'nd-imagegen');

  // 1) 单输出文本卡片 Shift+左键拖到多输入目标卡片：按类型直连「提示词」，不弹输入端口选择卡
  fire(nodeEl('nd-prompt'), 'mousedown', { button: 0, shiftKey: true, clientX: 180, clientY: 110 });
  assert.equal(engine.wiringState?.mode, 'shift');
  assert.equal(engine.wiringState.sources.length, 1);
  engine.handleWiringHoverTarget(imagegenNode, 700, 260);
  assert.equal(host.document.querySelector('[data-port-picker="in"]'), null, '单输出卡片不得弹出输入端口选择卡');
  assert.equal(engine.wiringState?.targetPort?.port_id, 'prompt', '文本输出应自动匹配 TEXT 输入口「提示词」');
  fire(nodeEl('nd-imagegen'), 'mouseup', { button: 0, clientX: 700, clientY: 260 });
  assert.equal(engine.wiringState, null);
  assert.equal(engine.connections.length, 1);
  assert.equal(engine.connections[0].from_node, 'nd-prompt');
  assert.equal(engine.connections[0].to_port, 'prompt');

  // 2) 单输出图像卡片 Shift+左键同样直连 IMAGE 输入口「参考图」，不弹选择卡
  fire(nodeEl('nd-img-a'), 'mousedown', { button: 0, shiftKey: true, clientX: 180, clientY: 310 });
  engine.handleWiringHoverTarget(imagegenNode, 700, 420);
  assert.equal(host.document.querySelector('[data-port-picker="in"]'), null, '单输出图像卡片不得弹出输入端口选择卡');
  assert.equal(engine.wiringState?.targetPort?.port_id, 'reference_image', '图像输出应自动匹配 IMAGE 输入口「参考图」');
  host.window.dispatchEvent(new host.MiniEvent('keyup', { key: 'Shift' }));
  fire(nodeEl('nd-imagegen'), 'mouseup', { button: 0, clientX: 700, clientY: 420 });
  assert.equal(engine.connections.filter((c) => c.to_port === 'reference_image').length, 1);

  // 3) 框选多张图后 Shift+左键从任一选中卡片拖到目标卡片：批量接入参考图，按选择顺序创建 3 条连线
  engine.selectedNodeIds.clear();
  ['nd-img-a', 'nd-img-b', 'nd-img-c'].forEach((id) => engine.selectedNodeIds.add(id));
  engine.selectedNodeId = 'nd-img-b';
  // 重新从空连线开始，避免步骤 2 的单条旧参考图连线影响顺序断言
  engine.connections = engine.connections.filter((c) => c.to_port !== 'reference_image');
  engine.render();
  fire(nodeEl('nd-img-b'), 'mousedown', { button: 0, shiftKey: true, clientX: 180, clientY: 430 });
  assert.equal(engine.wiringState?.sources?.length, 3, '框选的多张图应全部纳入批量拖线来源');
  engine.handleWiringHoverTarget(imagegenNode, 700, 420);
  assert.equal(host.document.querySelector('[data-port-picker="in"]'), null, '批量单输出拖线不应弹出输入端口选择卡');
  assert.equal(engine.wiringState?.targetPort?.port_id, 'reference_image');
  fire(nodeEl('nd-imagegen'), 'mouseup', { button: 0, clientX: 700, clientY: 420 });
  const batchConns = engine.connections.filter((c) => c.to_port === 'reference_image');
  assert.deepEqual(batchConns.map((c) => c.from_node), ['nd-img-a', 'nd-img-b', 'nd-img-c'], '框选批量接入应按选择顺序生成连线');
  assert.equal(engine.connections.filter((c) => c.to_port === 'prompt').length, 1, '原有文本连线应保留');
  assert.ok(host.document.querySelector('.port-count-badge'), '批量接入 3 张图后参考图端口应显示数量徽标');

  // 4) 顺序列表通过真实 mousedown + window mousemove 拖动（事件绑定与捕获路径）生效
  host.document.querySelector('.port-count-badge').click();
  const popover = host.document.querySelector('.gw-canvas-port-order-popover');
  assert.ok(popover);
  let rows = popover.querySelectorAll('.gw-canvas-port-order-item');
  rows.forEach((row, idx) => {
    row.getBoundingClientRect = () => ({ left: 100, top: 100 + idx * 40, width: 240, height: 38, right: 340, bottom: 138 + idx * 40 });
  });
  fire(rows[2], 'mousedown', { button: 0, clientY: 182 });
  assert.ok(engine.portOrderDrag, 'mousedown 列表项应开始拖动');
  host.window.dispatchEvent(new host.MiniEvent('mousemove', { clientY: 102 }));
  rows = popover.querySelectorAll('.gw-canvas-port-order-item');
  assert.equal(rows[0].dataset.orderKey, batchConns[2].connection_id, 'window mousemove 应把第 3 项拖到首位');
  assert.equal(engine.connections.filter((c) => c.to_port === 'reference_image')[0].connection_id, batchConns[2].connection_id, '拖动后连线顺序应同步');
  host.window.dispatchEvent(new host.MiniEvent('mouseup', { clientY: 102 }));
  assert.equal(engine.portOrderDrag, null, 'mouseup 应结束拖动并清理状态');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(host.document.querySelector('.gw-canvas-port-order-popover'), null);
});

test('AC10：卡片可向负坐标自由拖动、顺序拖动具备指针捕获加固、亮色节点菜单分区与画布总览卡片补齐', async () => {
  const topology = {
    canvas_id: 'cv-780-neg',
    project_id: 'prj-demo',
    version: 1,
    nodes: [
      { entity_id: 'nd-drag', kind: 'text_prompt', title: '可拖动卡片', position: { x: 40, y: 40 } },
      { entity_id: 'nd-obstacle', kind: 'image_asset', title: '障碍卡片', position: { x: 120, y: 40 } },
    ],
    connections: [],
  };
  const host = createCanvasHost({ topology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780-neg', { id: 'cv-780-neg', project_id: 'prj-demo' });
  engine.zoom = 1; engine.panX = 0; engine.panY = 0;
  const node = engine.nodes.find((n) => n.entity_id === 'nd-drag');
  // 1) 拖动到左上方负坐标：不再被 Math.max(10/16) 夹回正坐标
  engine.startDragNodes(node, { clientX: 100, clientY: 100 });
  engine.onMouseMove({ clientX: 10, clientY: 5 });
  assert.deepEqual({ x: node.position.x, y: node.position.y }, { x: -50, y: -55 }, '卡片应允许拖到负坐标（左上方向无边界）');
  engine.isDraggingNode = false;
  engine.activeDragNode = null;

  // 2) 防遮挡推挤也允许推到障碍物左侧/上方的负坐标区域
  const resolved = engine.resolveNonOverlappingPosition(node, { x: -10, y: -10 });
  assert.ok(resolved.x < 16 || resolved.y < 16, '防遮挡算法不应把负坐标夹回 16 以上');
  const leftPush = engine.resolveNonOverlappingPosition(node, { x: 30, y: 40 }, new Set(['nd-obstacle']));
  assert.equal(leftPush.x, 30, '排除障碍物后应保持负/左侧坐标不强制右移');
  // 泳道包围盒同步允许负坐标
  const lane = { entity_id: 'lane-1', kind: 'scene_swimlane', title: '泳道', position: { x: 0, y: 0 }, params: { member_ids: ['nd-drag'] } };
  engine.nodes.push(lane);
  engine.recomputeSwimlaneBounds(lane);
  assert.ok(lane.position.x < 8 && lane.position.y < 8, '泳道包围盒左上角应允许负坐标');

  // 3) 顺序列表拖动加固：popover 标记 popover/self，且 startPortOrderDrag 支持指针捕获与行级监听
  const workspaceSrc = ['web/js/modules/canvas-workspace/port-order.js', 'web/js/modules/canvas-workspace.js'].map(rel => readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
  assert.match(workspaceSrc, /data-floating-content', 'self'/);
  assert.match(workspaceSrc, /data-floating-kind', 'popover'/);
  assert.match(workspaceSrc, /setPointerCapture\(drag\.pointerId\)/);
  assert.match(workspaceSrc, /bind\(drag\.row\)/);

  // 4) 亮色节点菜单分区覆盖全局 [data-section] 暗色渐变；画布总览卡片/标题/徽标/胶囊有浅色覆盖
  const storyboard = readFileSync(path.join(ROOT, 'web/pages/storyboard.html'), 'utf8');
  assert.match(storyboard, /html\[data-theme="light"\] \.gw-canvas-node-menu-section[\s\S]*?background: rgb\(246 245 241\) !important;/);
  assert.match(storyboard, /html\[data-theme="light"\] \.gw-canvas-node-menu-cat-group \{ background: rgb\(246 245 241\); border-color: rgb\(198 196 188\); color: rgb\(30 32 36\); \}/);
  const overviewCss = readFileSync(path.join(ROOT, 'web/css/pages/canvas-overview.css'), 'utf8');
  assert.match(overviewCss, /\[data-theme="light"\] \.ws-card\.canvas-overview-card/);
  assert.match(overviewCss, /\[data-theme="light"\] \.ws-card\.canvas-overview-card \{\s*background: linear-gradient\(170deg, rgb\(255 255 255\)/);
  assert.match(overviewCss, /\[data-theme="light"\] \.ws-card\.canvas-overview-card \.ws-card-title \{ color: rgb\(30 32 36\) !important; \}/);
  const embeds = readFileSync(path.join(ROOT, 'web/embeds/canvas-list.html'), 'utf8');
  assert.match(embeds, /canvas-overview\.css\?v=20261224-qin780-light/);
});

test('AC11：顺序列表同名来源可区分、拖动具备浮起幽灵与让位动画、节点菜单仅高亮单个悬停卡片', async () => {
  const assetNode = (id, title, extra = {}) => ({
    entity_id: id,
    kind: 'image_asset',
    title,
    position: { x: 40, y: 40 },
    params: Object.assign({ asset_id: null, display_path: null }, extra.params || {}),
    refs: Object.assign({ asset_id: null, job_id: null }, extra.refs || {}),
    in_ports: [],
    out_ports: [{ port_id: 'image', name: '图像输出', data_type: 'IMAGE' }],
  });
  const topology = {
    canvas_id: 'cv-780-labels',
    project_id: 'prj-demo',
    version: 1,
    nodes: [
      assetNode('nd-image-asset-my1dbxhb-aaa1', '图像素材'),
      assetNode('nd-image-asset-my1dbxhb-bbb2', '图像素材'),
      assetNode('nd-image-asset-my1dbxhb-ccc3', '图像素材', { params: { asset_id: 'asset-sunset' }, refs: { asset_id: 'asset-sunset' } }),
      assetNode('nd-image-asset-my1dbxhb-ddd4', '主角参考', { params: { asset_id: 'asset-sunset' }, refs: { asset_id: 'asset-sunset' } }),
      {
        entity_id: 'nd-gen',
        kind: 'image_generate',
        title: 'AI 图像生成',
        position: { x: 640, y: 40 },
        in_ports: [{ port_id: 'prompt', name: '提示词', data_type: 'TEXT' }, { port_id: 'reference_image', name: '参考图', data_type: 'IMAGE' }],
        out_ports: [{ port_id: 'image', name: '生成图像', data_type: 'IMAGE' }],
      },
    ],
    connections: [
      { id: 'c1', from_node: 'nd-image-asset-my1dbxhb-aaa1', from_port: 'image', to_node: 'nd-gen', to_port: 'reference_image', data_type: 'IMAGE' },
      { id: 'c2', from_node: 'nd-image-asset-my1dbxhb-bbb2', from_port: 'image', to_node: 'nd-gen', to_port: 'reference_image', data_type: 'IMAGE' },
      { id: 'c3', from_node: 'nd-image-asset-my1dbxhb-ccc3', from_port: 'image', to_node: 'nd-gen', to_port: 'reference_image', data_type: 'IMAGE' },
      { id: 'c4', from_node: 'nd-image-asset-my1dbxhb-ddd4', from_port: 'image', to_node: 'nd-gen', to_port: 'reference_image', data_type: 'IMAGE' },
    ],
  };
  const host = createCanvasHost({ topology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780-labels', { id: 'cv-780-labels', project_id: 'prj-demo' });
  engine.projectAssets = [{ asset_id: 'asset-sunset', title: '日落.png', media_type: 'image' }];

  const entries = engine.getInputPortConnections('nd-gen', 'reference_image');
  const labels = entries.map((item) => item.sourceTitle);
  assert.equal(new Set(labels).size, labels.length, '同名来源必须可区分');
  assert.ok(labels.includes('图像素材（日落.png）'), '已选素材应显示素材名');
  assert.ok(labels.some((label) => /^图像素材 #aaa1$/.test(label)), '无素材的同名节点应追加稳定短 ID');
  assert.ok(labels.some((label) => /^图像素材 #bbb2$/.test(label)));
  assert.ok(labels.includes('主角参考'), '已区分的自定义唯一标题即使关联素材也保持原样');
  assert.ok(!labels.includes('主角参考（日落.png）'), '自定义唯一标题不应被拼上素材名');

  // 拖动开始时切换排序中状态，结束清理（幽灵节点在无 cloneNode 的轻量 DOM 中自动跳过）
  engine.openPortOrderPopover(engine.nodes.find((n) => n.entity_id === 'nd-gen'), 'reference_image', null);
  const popover = host.document.querySelector('.gw-canvas-port-order-popover');
  assert.ok(popover, '应打开顺序弹层');
  const popupText = popover.querySelectorAll('.gw-canvas-port-order-source')
    .map((el) => el._textContent || el.textContent || '')
    .join(' | ');
  assert.ok(popupText.includes('图像素材 #aaa1') && popupText.includes('图像素材 #bbb2') && popupText.includes('日落.png'), `弹层来源文案应可区分：${popupText}`);
  const firstRow = popover.querySelectorAll('.gw-canvas-port-order-item')[0];
  firstRow.getBoundingClientRect = () => ({ left: 100, top: 100, width: 240, height: 36, right: 340, bottom: 136 });
  engine.startPortOrderDrag({ button: 0, preventDefault() {}, stopPropagation() {} }, firstRow);
  assert.equal(popover.classList.contains('is-sorting'), true, '拖动中弹层应进入排序态');
  assert.equal(firstRow.classList.contains('is-dragging'), true, '被拖行应标记占位态');
  engine.finishPortOrderDrag();
  assert.equal(popover.classList.contains('is-sorting'), false, '松手后应退出排序态');
  assert.equal(firstRow.classList.contains('is-dragging'), false, '松手后应清理占位态');
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));

  const workspaceSrc = ['web/js/modules/canvas-workspace/port-order.js', 'web/js/modules/canvas-workspace.js'].map(rel => readFileSync(path.join(ROOT, rel), 'utf8')).join('\n');
  assert.match(workspaceSrc, /createPortOrderGhost\(drag, e\)/);
  assert.match(workspaceSrc, /gw-canvas-port-order-ghost/);
  assert.match(workspaceSrc, /animatePortOrderShift\(nextRows, beforeTops, dragged\)/);

  const storyboard = readFileSync(path.join(ROOT, 'web/pages/storyboard.html'), 'utf8');
  assert.match(storyboard, /\.gw-canvas-port-order-ghost \{[\s\S]*?transition: transform 0\.14s/);
  assert.match(storyboard, /\.gw-canvas-port-order-ghost\.is-lifted \{ transform: rotate\(-1\.2deg\) scale\(1\.03\)/);
  assert.match(storyboard, /\.gw-canvas-port-order-item \{[\s\S]*?transition: transform 0\.18s/);
  assert.match(storyboard, /html\[data-theme="light"\] \.gw-canvas-node-menu-panel \.gw-canvas-node-menu-section\[data-section\]:hover :is\(span, strong, small, p, a, label\) \{ color: inherit !important; \}/);
  assert.match(storyboard, /\.gw-canvas-node-menu-panel \.gw-canvas-node-menu-section \.gw-canvas-node-menu-item:hover \.gw-canvas-node-menu-item-main,\s*html\[data-theme="light"\] \.gw-canvas-node-menu-panel \.gw-canvas-node-menu-section \.gw-canvas-node-menu-item:focus-visible \.gw-canvas-node-menu-item-main \{ color: rgb\(117 85 28\) !important; \}/);
  assert.doesNotMatch(storyboard, /\.gw-canvas-node-menu-section:hover \{ border-color: rgb\(186 183 174\)/);
});

test('AC12：首审返修——未知自定义节点未声明容量时历史多条入线完整保留且不置脏', async () => {
  const legacyTopology = {
    canvas_id: 'cv-780',
    project_id: 'prj-demo',
    version: 3,
    nodes: [
      { entity_id: 'legacy-a', kind: 'process', title: '旧节点A', position: { x: 40, y: 40 }, out_ports: [{ port_id: 'out', name: '输出', data_type: 'TEXT' }] },
      { entity_id: 'legacy-b', kind: 'process', title: '旧节点B', position: { x: 40, y: 220 }, out_ports: [{ port_id: 'out', name: '输出', data_type: 'TEXT' }] },
      { entity_id: 'legacy-c', kind: 'process', title: '旧节点C', position: { x: 380, y: 120 }, in_ports: [{ port_id: 'in', name: '输入', data_type: 'TEXT' }], out_ports: [] },
    ],
    connections: [
      { connection_id: 'legacy-c1', from: 'legacy-a', to: 'legacy-c', from_port: 'out', to_port: 'in', data_type: 'TEXT' },
      { connection_id: 'legacy-c2', from: 'legacy-b', to: 'legacy-c', from_port: 'out', to_port: 'in', data_type: 'TEXT' },
    ],
  };
  const host = createCanvasHost({ topology: legacyTopology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });

  const legacyNode = engine.nodes.find((n) => n.entity_id === 'legacy-c');
  assert.equal(engine.getInputPortCapacity(legacyNode, 'in'), null, '未知节点未声明 max_connections 的端口应视为不限，与后端兼容策略一致');
  assert.deepEqual(engine.connections.map((c) => c.connection_id), ['legacy-c1', 'legacy-c2'], '加载旧画布不得裁剪历史入线');
  assert.equal(engine.isDirty, false, '仅加载未知节点旧画布不应被容量收敛置脏');
  const notice = host.document.querySelector('[data-canvas-notice]');
  assert.equal(notice?.hidden ?? true, true, '不应出现自动移除连线提示');
  assert.deepEqual(engine.buildSavePayload().connections.map((c) => c.connection_id), ['legacy-c1', 'legacy-c2'], '保存载荷必须保留 2 条历史入线');

  // 显式合法 max_connections 仍按其限制；非法值不误判为容量 1
  assert.equal(engine.getInputPortCapacity({ entity_id: 'legacy-limit', kind: 'process', in_ports: [{ port_id: 'in', data_type: 'TEXT', max_connections: 2 }] }, 'in'), 2);
  assert.equal(engine.getInputPortCapacity({ entity_id: 'legacy-bad', kind: 'process', in_ports: [{ port_id: 'in', data_type: 'TEXT', max_connections: 0 }] }, 'in'), null);
});

test('AC13：首审返修——顺序弹层点击其他节点/连线关闭、自定义标题不拼素材名、多输出源端口高亮实际端口', async () => {
  const assetNode = (id, title, y, extra = {}) => ({
    entity_id: id,
    kind: 'image_asset',
    title,
    position: { x: 100, y },
    params: Object.assign({ asset_id: null, display_path: null }, extra.params || {}),
    refs: Object.assign({ asset_id: null, job_id: null }, extra.refs || {}),
    in_ports: [],
    out_ports: [{ port_id: 'image', name: '图像输出', data_type: 'IMAGE' }],
  });
  const topology = {
    canvas_id: 'cv-780',
    project_id: 'prj-demo',
    version: 2,
    nodes: [
      { entity_id: 'nd-prompt', kind: 'text_prompt', title: '提示词', position: { x: 100, y: 20 } },
      assetNode('nd-img-a', '图A', 260),
      assetNode('nd-img-b', '图B', 400),
      assetNode('nd-img-custom', '主角参考', 540, { params: { asset_id: 'asset-sunset' }, refs: { asset_id: 'asset-sunset' } }),
      {
        entity_id: 'nd-imagegen',
        kind: 'image_generate',
        title: '生图',
        position: { x: 680, y: 260 },
        in_ports: [{ port_id: 'prompt', name: '提示词', data_type: 'TEXT' }, { port_id: 'reference_image', name: '参考图', data_type: 'IMAGE' }],
        out_ports: [{ port_id: 'image', name: '生成图像', data_type: 'IMAGE' }],
      },
      {
        entity_id: 'nd-workflow',
        kind: 'workflow_tool',
        title: '工作流',
        position: { x: 680, y: 20 },
        in_ports: [{ port_id: 'prompt', name: '文本参数', data_type: 'TEXT' }],
        out_ports: [
          { port_id: 'image', name: '图像输出', data_type: 'IMAGE' },
          { port_id: 'video', name: '视频输出', data_type: 'VIDEO' },
          { port_id: 'text', name: '元数据输出', data_type: 'TEXT' },
        ],
      },
    ],
    connections: [
      { connection_id: 'conn-a', from: 'nd-img-a', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
      { connection_id: 'conn-b', from: 'nd-img-b', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
      { connection_id: 'conn-custom', from: 'nd-img-custom', to: 'nd-imagegen', from_port: 'image', to_port: 'reference_image', data_type: 'IMAGE' },
    ],
  };
  const host = createCanvasHost({ topology });
  const engine = host.window.CanvasWorkspaceEngine;
  await engine.loadAndRenderCanvas('cv-780', { id: 'cv-780', project_id: 'prj-demo' });
  engine.projectAssets = [{ asset_id: 'asset-sunset', title: '日落.png', media_type: 'image' }];
  host.document.activeElement = host.document.body;
  const nodeEl = (id) => host.document.querySelector(`[data-node-id="${id}"]`);
  const portEl = (nodeId, type, portId) => nodeEl(nodeId).querySelector(`.port-item[data-port-type="${type}"][data-port-id="${portId}"]`);

  // 1) 自定义唯一标题关联素材后仍保持原样，不拼素材名
  const customEntry = engine.getInputPortConnections('nd-imagegen', 'reference_image').find((e) => e.sourceId === 'nd-img-custom');
  assert.equal(customEntry.sourceTitle, '主角参考');
  assert.equal(customEntry.sourceDetail, '');

  // 2) 点击其他节点卡片（stopPropagation）时顺序弹层仍应在捕获阶段关闭
  engine.openPortOrderPopover(engine.nodes.find((n) => n.entity_id === 'nd-imagegen'), 'reference_image', null);
  assert.ok(engine.portOrderPopoverEl, '顺序弹层应已打开');
  nodeEl('nd-prompt').dispatchEvent(new host.MiniEvent('mousedown', { bubbles: true, button: 0, clientX: 120, clientY: 40 }));
  assert.equal(engine.portOrderPopoverEl, null, '点击其他节点卡片应关闭顺序弹层');
  assert.equal(host.document.querySelector('.gw-canvas-port-order-popover'), null);
  host.window.dispatchEvent(new host.MiniEvent('mouseup', { button: 0, clientX: 120, clientY: 40 }));

  // 3) 点击连线（mousedown 自身 stopPropagation）时顺序弹层同样关闭
  engine.openPortOrderPopover(engine.nodes.find((n) => n.entity_id === 'nd-imagegen'), 'reference_image', null);
  assert.ok(engine.portOrderPopoverEl, '顺序弹层应再次打开');
  const hitPath = host.document.querySelector('.wire-group .canvas-topology-wire-hit');
  assert.ok(hitPath, '画布应存在连线命中路径');
  hitPath.dispatchEvent(new host.MiniEvent('mousedown', { bubbles: true, button: 0, clientX: 700, clientY: 320 }));
  assert.equal(engine.portOrderPopoverEl, null, '点击连线应关闭顺序弹层');

  // 4) 多输出节点从第二个输出端口拖线时，源高亮必须落在实际 port_id 对应行
  const videoPort = portEl('nd-workflow', 'out', 'video');
  videoPort.dispatchEvent(new host.MiniEvent('mousedown', { bubbles: true, button: 0, clientX: 760, clientY: 105 }));
  assert.equal(engine.wiringState?.sourcePort?.port_id, 'video');
  const highlighted = host.document.querySelectorAll('.port-item.is-port-wiring-source');
  assert.equal(highlighted.length, 1, '仅实际源端口行应高亮');
  assert.equal(highlighted[0].dataset.portId, 'video', '源高亮应精确匹配 dragging 的 port_id 而不是同方向第一行');
  assert.equal(portEl('nd-workflow', 'out', 'image').classList.contains('is-port-wiring-source'), false);
  host.window.dispatchEvent(new host.MiniEvent('keydown', { key: 'Escape' }));
  assert.equal(engine.wiringState, null, 'Esc 应取消拖线并清理高亮');
});
