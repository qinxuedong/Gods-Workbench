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
 *
 * canvas-workspace.js — 智能画布交互式多模态节点编辑器（QIN-768）
 * 覆盖：15 节点目录加载、Tab/右键宽弹窗创建、选中右侧自动连线、防遮挡自动间距、
 * 点选/框选/中键平移/滚轮缩放、Shift+左/右键多端口放大连线、Delete 删除、
 * Ctrl+G/Shift+G 分组解组、CAS expected_version 保存与 202 持久任务轮询。
 */

(function (global) {
  'use strict';

  const PORT_COLORS = {
    TEXT: "#38bdf8",
    MODEL: "#dfc384",
    CLIP: "#38bdf8",
    CONDITIONING: "#38bdf8",
    IMAGE: "#10b981",
    VIDEO: "#dfc384",
    AUDIO: "#38bdf8",
    MASK: "#f472b6",
    LATENT: "#c084fc",
    VAE: "#f43f5e",
    ANY: "#dfc384",
    CONDITION: "#a5f3fc",
    DEFAULT: "#94a3b8",
  };

  const SPINDLE_STEPS = [
    { len: 44, width: 0.45, opacity: 0.16 },
    { len: 35, width: 0.75, opacity: 0.20 },
    { len: 26, width: 1.05, opacity: 0.24 },
    { len: 18, width: 1.35, opacity: 0.28 },
    { len: 11, width: 1.65, opacity: 0.32 },
    { len: 5, width: 1.95, opacity: 0.40 },
  ];

  const DEFAULT_NODE_WIDTH = 248;
  const DEFAULT_NODE_HEIGHT = 180;
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 2.0;
  const TERMINAL_JOB_STATES = new Set(['completed', 'failed', 'cancelled']);

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isTextInputElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (el.isContentEditable) return true;
    return false;
  }

  function isInteractiveControlElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isTextInputElement(el)) return true;
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'BUTTON' || tag === 'A' || tag === 'OPTION') return true;
    const role = String(el.getAttribute?.('role') || '').toLowerCase();
    return ['button', 'textbox', 'combobox', 'searchbox', 'menuitem', 'option', 'tab'].includes(role);
  }

  function normalizeMaxConnections(value) {
    if (value === null) return null;
    if (value === undefined) return 1;
    const num = Number(value);
    return Number.isFinite(num) && num >= 1 ? Math.floor(num) : 1;
  }

  function escapeSelector(value) {
    if (global.CSS && typeof global.CSS.escape === 'function') {
      return global.CSS.escape(String(value));
    }
    return String(value).replace(/["\\]/g, '\\$&');
  }

  function portsCompatible(outType, inType) {
    const a = String(outType || 'ANY').toUpperCase();
    const b = String(inType || 'ANY').toUpperCase();
    if (a === 'ANY' || b === 'ANY' || a === 'DEFAULT' || b === 'DEFAULT') return true;
    return a === b;
  }

  class CanvasWorkspaceEngine {
    constructor() {
      this.currentCanvasId = null;
      this.currentCanvasMeta = null;
      this.nodes = [];
      this.connections = [];
      this.catalog = null;
      this.catalogPromise = null;
      this.catalogError = null;
      this.projectAssets = [];

      // 选择状态（兼容单选 selectedNodeId 与多选 selectedNodeIds）
      this.selectedNodeId = null;
      this.selectedNodeIds = new Set();
      this.hoveredNodeId = null;

      // 视口变换
      this.zoom = 1;
      this.panX = 0;
      this.panY = 0;
      this.minNodeGap = 24;

      // 交互状态机
      this.isDraggingNode = false;
      this.activeDragNode = null;
      this.dragStartClient = { x: 0, y: 0 };
      this.dragOrigins = new Map();
      this.isPanning = false;
      this.spaceHeld = false;
      this.spacePanActive = false;
      this.suppressWireClick = false;
      this.panStart = { x: 0, y: 0, panX: 0, panY: 0 };
      this.isMarquee = false;
      this.marqueeStart = { x: 0, y: 0 };

      // Shift+左/右键多端口放大连线状态与端口圆点直拖状态
      this.wiringState = null;
      this.portPickerEl = null;
      // QIN-770 高阶手势控制器（金色轨迹删节点/断线、拖放替换自动重连）
      this.gestures = null;

      // QIN-780：多图端口顺序弹层与拖拽状态
      this.portOrderPopoverEl = null;
      this.portOrderState = null;
      this.portOrderDrag = null;
      this.portOrderEscHandler = null;

      // 连线选中/删除状态与一次性提示（QIN-780）
      this.selectedConnectionId = null;
      this.wireNoticeEl = null;
      this.wireNoticeTimer = null;
      this.helpPanelEl = null;
      this.helpBtnEl = null;

      // 保存与异步并发控制
      this.isDirty = false;
      this.saveInFlight = false;
      this.saveStatus = 'clean'; // clean | dirty | saving | conflict | error
      this.statusBanner = null;
      this.canvasLoadSeq = 0;
      this.loadAbortController = null;

      // 节点级运行态与轮询托管
      this.nodeRuntimeStates = new Map();
      this.runningNodeLocks = new Set();
      this.activeJobPolls = new Map(); // job_id -> { timerId, canvasId, token, nodeIds }
      this.pollIntervalMs = 600;
      this.lastPointerWorld = { x: 160, y: 120 };

      // DOM 引用
      this.workspaceStageEl = null;
      this.stageEl = null;
      this.viewportEl = null;
      this.nodesLayerEl = null;
      this.wiresSvgEl = null;
      this.marqueeEl = null;
      this.bannerEl = null;
      this.saveBtnEl = null;
      this.saveStateEl = null;
      this.zoomLabelEl = null;
      this.initialized = false;
    }

    init() {
      if (this.initialized) return;
      this.workspaceStageEl = document.getElementById('canvasWorkspaceStage');
      this.stageEl = document.getElementById('canvasTopologyStage');
      this.viewportEl = document.getElementById('canvasTopologyViewport') || this.stageEl;
      this.nodesLayerEl = document.getElementById('canvasTopologyNodesLayer');
      this.wiresSvgEl = document.getElementById('canvasTopologyWiresSvg');
      this.marqueeEl = document.getElementById('canvasMarqueeRect');
      this.bannerEl = document.getElementById('canvasWorkspaceBanner');
      this.saveBtnEl = document.getElementById('btnSaveCanvasTopology');
      this.saveStateEl = document.getElementById('workspaceCanvasSaveState');
      this.zoomLabelEl = document.getElementById('workspaceCanvasZoomLabel');
      this.helpPanelEl = document.getElementById('canvasWorkspaceHelpPanel');
      this.helpBtnEl = document.getElementById('btnCanvasWorkspaceHelp');

      if (!this.stageEl || !this.nodesLayerEl || !this.wiresSvgEl) return;
      this.initialized = true;

      // 舞台鼠标交互：左键框选/清选、中键平移、右键弹出节点创建菜单
      this.stageEl.addEventListener('mousedown', (e) => this.onStageMouseDown(e));
      this.stageEl.addEventListener('contextmenu', (e) => this.onStageContextMenu(e));
      this.stageEl.addEventListener('wheel', (e) => this.onStageWheel(e), { passive: false });
      this.stageEl.addEventListener('mousemove', (e) => {
        this.lastPointerWorld = this.clientToWorld(e.clientX, e.clientY);
      });

      window.addEventListener('mousemove', (e) => this.onMouseMove(e));
      window.addEventListener('mouseup', (e) => this.onMouseUp(e));
      window.addEventListener('keydown', (e) => this.onKeyDown(e));
      window.addEventListener('keyup', (e) => this.onKeyUp(e));
      window.addEventListener('blur', () => this.onWindowBlur());

      // QIN-780：连线点击命中（选中/删除），mousedown 阻断防止穿透到空白框选
      this.wiresSvgEl.addEventListener('mousedown', (e) => this.onWiresMouseDown(e));
      this.wiresSvgEl.addEventListener('click', (e) => this.onWiresClick(e));

      // QIN-780：操作提示浮层展开/收起与点击外部关闭
      this.helpBtnEl?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleHelpPanel();
      });
      // 返修：节点卡片与连线会 stopPropagation 阻断冒泡，外部点击关闭必须在捕获阶段执行
      document.addEventListener('mousedown', (e) => {
        if (this.portOrderPopoverEl && !this.portOrderPopoverEl.contains?.(e.target) && !e.target?.closest?.('[data-port-order-trigger]')) {
          this.closePortOrderPopover();
        }
        if (!this.helpPanelEl || this.helpPanelEl.hidden) return;
        if (this.helpPanelEl.contains?.(e.target) || this.helpBtnEl?.contains?.(e.target)) return;
        this.toggleHelpPanel(false);
      }, true);

      document.getElementById('btnExportCanvasGodmap')?.addEventListener('click', () => this.exportCurrentCanvas());
      document.getElementById('btnOpenCanvasNodeMenu')?.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openNodeMenu({ triggerEl: e.currentTarget });
      });
      this.saveBtnEl?.addEventListener('click', () => this.saveTopology());
      document.getElementById('btnCanvasZoomReset')?.addEventListener('click', () => {
        this.zoom = 1;
        this.panX = 0;
        this.panY = 0;
        this.applyViewportTransform();
      });

      window.addEventListener('gw:render-canvas-workspace', (e) => {
        if (e.detail?.id) {
          window.__gwPendingCanvasOpen = null;
          this.loadAndRenderCanvas(e.detail.id, e.detail);
        }
      });
      if (window.__gwPendingCanvasOpen && window.__gwPendingCanvasOpen.id) {
        const pendingCanvas = window.__gwPendingCanvasOpen;
        window.__gwPendingCanvasOpen = null;
        this.loadAndRenderCanvas(pendingCanvas.id, pendingCanvas);
      }

      this.applyViewportTransform();
      this.initGestures();
    }

    initGestures() {
      if (this.gestures) return this.gestures;
      if (global.GWCanvasGestures?.attach) {
        this.gestures = global.GWCanvasGestures.attach(this);
        return this.gestures;
      }
      if (typeof document !== 'undefined' && document.head && typeof document.createElement === 'function') {
        const existing = document.querySelector?.('script[data-gw-canvas-gestures]');
        if (!existing) {
          const script = document.createElement('script');
          script.src = '/static/js/modules/canvas-gestures.js?v=20261224-qin770';
          script.setAttribute('data-gw-canvas-gestures', '1');
          script.onload = () => {
            if (!this.gestures && global.GWCanvasGestures?.attach) {
              this.gestures = global.GWCanvasGestures.attach(this);
            }
          };
          document.head.appendChild(script);
        }
      }
      return null;
    }

    isCanvasActive() {
      if (!this.stageEl) return false;
      if (this.workspaceStageEl && this.workspaceStageEl.hidden) return false;
      return true;
    }

    abortAllInFlight() {
      if (this.loadAbortController) {
        try { this.loadAbortController.abort(); } catch (_) {}
        this.loadAbortController = null;
      }
      this.activeJobPolls.forEach((entry) => {
        if (entry?.timerId) clearTimeout(entry.timerId);
      });
      this.activeJobPolls.clear();
      this.runningNodeLocks.clear();
      this.closePortPicker();
      this.wiringState = null;
      this.gestures?.cancelAll?.();
      this.cleanupWiringDom();
    }

    async ensureCatalogLoaded(force = false) {
      if (!force && this.catalog && Array.isArray(this.catalog.nodes) && this.catalog.nodes.length) {
        return this.catalog;
      }
      if (!force && this.catalogPromise) return this.catalogPromise;

      this.catalogError = null;
      this.catalogPromise = (async () => {
        try {
          const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)('/api/canvases/node-catalog', { credentials: 'same-origin' });
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !Array.isArray(data.nodes)) {
            const msg = data?.detail?.message || `加载节点目录失败 (HTTP ${res.status})`;
            throw new Error(msg);
          }
          this.catalog = data;
          this.catalogError = null;
          return data;
        } catch (err) {
          this.catalogError = err?.message || '节点目录加载失败';
          this.showBanner('error', `节点目录加载失败：${this.catalogError}`, { actionLabel: '重试加载目录', onAction: () => this.ensureCatalogLoaded(true) });
          return null;
        } finally {
          this.catalogPromise = null;
        }
      })();

      return this.catalogPromise;
    }

    async loadProjectAssets(projectId) {
      if (!projectId) {
        this.projectAssets = [];
        return [];
      }
      try {
        const url = new URL('/api/asset-registry/assets', window.location.origin);
        url.searchParams.set('project_id', projectId);
        url.searchParams.set('limit', '100');
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(url.toString(), { credentials: 'same-origin' });
        if (!res.ok) return this.projectAssets;
        const data = await res.json().catch(() => ({}));
        const list = Array.isArray(data.assets)
          ? data.assets
          : Array.isArray(data.items)
            ? data.items
            : [];
        this.projectAssets = list;
        return list;
      } catch (_) {
        return this.projectAssets;
      }
    }

    async loadAndRenderCanvas(canvasId, meta = {}) {
      this.abortAllInFlight();
      const loadSeq = ++this.canvasLoadSeq;
      this.currentCanvasId = canvasId;
      const parameters = new URLSearchParams(window.location.search);
      const projectId = String(
        meta?.project_id || meta?.project || parameters.get('project_id') || parameters.get('project') || ''
      ).trim();
      this.currentCanvasMeta = { ...meta, ...(projectId ? { project_id: projectId, project: projectId } : {}) };
      this.selectedNodeId = null;
      this.selectedNodeIds.clear();
      this.selectedConnectionId = null;
      this.closePortOrderPopover();
      this.resetSpacePan();
      this.nodeRuntimeStates.clear();
      this.isDirty = false;
      this.setSaveStatus('clean');
      this.clearBanner();

      // 并行预热节点目录与项目资产
      const catalogTask = this.ensureCatalogLoaded(false);
      const assetsTask = projectId ? this.loadProjectAssets(projectId) : Promise.resolve([]);

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      this.loadAbortController = controller;

      try {
        if (!projectId) {
          const error = new Error('读取画布需要项目上下文');
          error.status = 400;
          error.code = 'PROJECT_CONTEXT_REQUIRED';
          error.detail = { code: error.code, message: error.message };
          error.kind = global.GWDegradation?.statusKind?.(error.status, error.detail) || 'error';
          throw error;
        }
        const endpoint = new URL(`/api/canvases/${encodeURIComponent(canvasId)}`, window.location.origin);
        endpoint.searchParams.set('project_id', projectId);
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(endpoint.toString(), {
          credentials: 'same-origin',
          ...(controller ? { signal: controller.signal } : {}),
        });
        const data = await res.json().catch(() => ({}));
        if (loadSeq !== this.canvasLoadSeq || this.currentCanvasId !== canvasId) return;

        if (!res.ok) {
          const detail = data?.detail;
          const error = new Error(detail?.message || (typeof detail === 'string' ? detail : `读取画布失败 (HTTP ${res.status})`));
          error.status = res.status;
          error.code = detail?.code || data?.code || '';
          error.detail = detail;
          error.kind = global.GWDegradation?.statusKind?.(error.status, detail) || 'error';
          throw error;
        }
        const responseProjectId = String(data.project_id || data.project || '').trim();
        if (responseProjectId && responseProjectId !== projectId) {
          const error = new Error('画布项目上下文不一致');
          error.status = 409;
          error.code = 'PROJECT_CONTEXT_MISMATCH';
          error.detail = { code: error.code, message: error.message };
          error.kind = global.GWDegradation?.statusKind?.(error.status, error.detail) || 'error';
          throw error;
        }

        await Promise.allSettled([catalogTask, assetsTask]);
        if (loadSeq !== this.canvasLoadSeq || this.currentCanvasId !== canvasId) return;

        this.nodes = Array.isArray(data.nodes) ? data.nodes.map((n) => this.hydrateNodeFromCatalog(n)) : [];
        this.connections = Array.isArray(data.connections) ? data.connections : [];
        const droppedOverCapacity = this.pruneOverCapacityConnections();
        this.currentCanvasMeta.version = Number.parseInt(data.version ?? meta.version ?? 1, 10) || 1;
        this.updateVersionBadge();

        if (data.viewport && typeof data.viewport === 'object') {
          this.panX = Number(data.viewport.x) || 0;
          this.panY = Number(data.viewport.y) || 0;
          this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(data.viewport.zoom) || 1));
        } else {
          this.panX = 0;
          this.panY = 0;
          this.zoom = 1;
        }
        this.applyViewportTransform();

        this.nodes.forEach((node) => {
          if (!global.GodCanvasGateNode?.isGate?.(node)) return;
          Object.assign(node, global.GodCanvasGateNode.gateMetadata(node));
        });
        this.recomputeAllSwimlaneBounds();
        this.render();
        global.GodCanvasGateNode?.decorateStage?.(this.stageEl, this.nodes);
        if (droppedOverCapacity > 0) {
          this.markDirty();
          this.showTransientNotice(`已自动移除 ${droppedOverCapacity} 条超出端口容量的连线`);
        }
      } catch (err) {
        if (err?.name === 'AbortError' || loadSeq !== this.canvasLoadSeq) return;
        console.warn('获取画布拓扑降级:', err);
        this.nodes = [];
        this.connections = [];
        this.renderError(err);
      }
    }

    hydrateNodeFromCatalog(rawNode) {
      const node = Object.assign({}, rawNode);
      const spec = this.findCatalogSpec(node.kind);
      if (spec) {
        if (!node.category) node.category = spec.category;
        if (!node.title) node.title = spec.label_zh;
        if (!node.icon_key) node.icon_key = spec.icon_key;
        const specInputs = Array.isArray(spec.inputs) ? spec.inputs : [];
        const specInputMap = new Map(specInputs.map((p) => [String(p.port_id), p]));
        const existingInputs = Array.isArray(node.in_ports) ? node.in_ports.slice() : [];
        const mergedInputs = existingInputs.map((port) => {
          const pid = String(port?.port_id || '');
          const specPort = specInputMap.get(pid);
          const hasOwnCap = port && Object.prototype.hasOwnProperty.call(port, 'max_connections');
          const cap = specPort && Object.prototype.hasOwnProperty.call(specPort, 'max_connections')
            ? normalizeMaxConnections(specPort.max_connections)
            : (hasOwnCap ? normalizeMaxConnections(port.max_connections) : 1);
          return {
            ...port,
            port_id: pid || port?.port_id,
            name: port?.name || specPort?.label || pid,
            data_type: port?.data_type || specPort?.data_type || 'TEXT',
            required: port?.required ?? Boolean(specPort?.required),
            max_connections: cap,
          };
        });
        specInputs.forEach((specPort) => {
          const pid = String(specPort.port_id);
          if (mergedInputs.some((p) => String(p.port_id) === pid)) return;
          mergedInputs.push({
            port_id: pid,
            name: specPort.label || pid,
            data_type: specPort.data_type || 'TEXT',
            required: Boolean(specPort.required),
            max_connections: normalizeMaxConnections(specPort.max_connections),
          });
        });
        node.in_ports = mergedInputs;
        if (!Array.isArray(node.out_ports)) {
          node.out_ports = (spec.outputs || []).map((p) => ({
            port_id: p.port_id,
            name: p.label || p.port_id,
            data_type: p.data_type || 'TEXT',
          }));
        }
        node.params = Object.assign({}, spec.default_params || {}, node.params || {});
      }
      if (!node.position || typeof node.position !== 'object') {
        node.position = { x: 80, y: 80 };
      }
      if (!node.refs || typeof node.refs !== 'object') {
        node.refs = { asset_id: null, job_id: null };
      }
      return node;
    }

    findCatalogSpec(kind) {
      const nodes = this.catalog?.nodes;
      if (!Array.isArray(nodes)) return null;
      return nodes.find((item) => item.kind === kind) || null;
    }

    // ------------------------------------------------------------------
    // 坐标换算与视口变换
    // ------------------------------------------------------------------
    clientToWorld(clientX, clientY) {
      const rect = this.stageEl?.getBoundingClientRect?.() || { left: 0, top: 0 };
      return {
        x: (clientX - rect.left - this.panX) / this.zoom,
        y: (clientY - rect.top - this.panY) / this.zoom,
      };
    }

    applyViewportTransform() {
      if (this.viewportEl && this.viewportEl !== this.stageEl) {
        this.viewportEl.style.transform = `translate(${Math.round(this.panX)}px, ${Math.round(this.panY)}px) scale(${this.zoom})`;
        this.viewportEl.style.transformOrigin = '0 0';
      }
      if (this.stageEl) {
        const gridStep = Math.max(8, 24 * this.zoom);
        this.stageEl.style.backgroundSize = `${gridStep}px ${gridStep}px`;
        this.stageEl.style.backgroundPosition = `${Math.round(this.panX)}px ${Math.round(this.panY)}px`;
      }
      if (this.zoomLabelEl) {
        this.zoomLabelEl.textContent = `${Math.round(this.zoom * 100)}%`;
      }
    }

    zoomAt(clientX, clientY, factor) {
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((this.zoom * factor).toFixed(3))));
      if (nextZoom === this.zoom) return;
      const rect = this.stageEl?.getBoundingClientRect?.() || { left: 0, top: 0 };
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      const worldX = (sx - this.panX) / this.zoom;
      const worldY = (sy - this.panY) / this.zoom;
      this.zoom = nextZoom;
      this.panX = sx - worldX * this.zoom;
      this.panY = sy - worldY * this.zoom;
      this.applyViewportTransform();
    }

    // ------------------------------------------------------------------
    // 防遮挡自动间距算法
    // ------------------------------------------------------------------
    getNodeBox(node, posOverride = null) {
      const el = this.nodesLayerEl?.querySelector?.(`[data-node-id="${escapeSelector(node.entity_id)}"]`);
      const width = (el && el.offsetWidth > 40 ? el.offsetWidth : DEFAULT_NODE_WIDTH);
      const height = (el && el.offsetHeight > 40 ? el.offsetHeight : DEFAULT_NODE_HEIGHT);
      const x = posOverride ? posOverride.x : (node.position?.x ?? 50);
      const y = posOverride ? posOverride.y : (node.position?.y ?? 50);
      return { x, y, width, height };
    }

    resolveNonOverlappingPosition(targetNode, preferredPos, excludeIds = new Set()) {
      const gap = Math.max(8, Number(this.minNodeGap) || 24);
      const box = this.getNodeBox(targetNode, preferredPos);
      let x = Math.round(box.x);
      let y = Math.round(box.y);

      const obstacles = this.nodes
        .filter((n) => n.entity_id !== targetNode.entity_id && n.kind !== 'scene_swimlane' && !excludeIds.has(n.entity_id))
        .map((n) => this.getNodeBox(n));

      for (let iter = 0; iter < 40; iter += 1) {
        let collided = false;
        for (const obs of obstacles) {
          const overlapX = (x < obs.x + obs.width + gap) && (x + box.width + gap > obs.x);
          const overlapY = (y < obs.y + obs.height + gap) && (y + box.height + gap > obs.y);
          if (overlapX && overlapY) {
            collided = true;
            const pushRight = (obs.x + obs.width + gap) - x;
            const pushLeft = (x + box.width + gap) - obs.x;
            const pushDown = (obs.y + obs.height + gap) - y;
            const pushUp = (y + box.height + gap) - obs.y;
            const minPush = Math.min(pushRight, pushDown, pushLeft, pushUp);
            if (minPush === pushRight) {
              x = Math.round(obs.x + obs.width + gap);
            } else if (minPush === pushDown) {
              y = Math.round(obs.y + obs.height + gap);
            } else if (minPush === pushLeft) {
              x = Math.round(obs.x - box.width - gap);
            } else if (minPush === pushUp) {
              y = Math.round(obs.y - box.height - gap);
            } else {
              x = Math.round(obs.x + obs.width + gap);
            }
            break;
          }
        }
        if (!collided) break;
      }

      return { x, y };
    }

    // ------------------------------------------------------------------
    // 节点创建菜单与选中右侧自动连线
    // ------------------------------------------------------------------
    async openNodeMenu(options = {}) {
      if (!this.isCanvasActive()) return;
      const catalog = await this.ensureCatalogLoaded(false);
      if (!catalog) return;
      const sourceNode = this.selectedNodeId
        ? this.nodes.find((n) => n.entity_id === this.selectedNodeId && n.kind !== 'scene_swimlane') || null
        : null;
      const spawnWorld = options.worldPos || this.lastPointerWorld || { x: 140, y: 120 };
      global.GWCanvasNodeMenu?.open?.({
        catalog,
        sourceNode,
        triggerEl: options.triggerEl || document.activeElement,
        onSelect: (kind) => {
          this.createNodeFromCatalog(kind, { sourceNode, worldPos: spawnWorld });
        },
      });
    }

    createNodeFromCatalog(kind, options = {}) {
      const spec = this.findCatalogSpec(kind);
      if (!spec || !global.GWCanvasNodeCards?.buildNodeFromCatalog) return null;

      const sourceNode = options.sourceNode || null;
      let preferredPos;
      if (sourceNode) {
        const srcBox = this.getNodeBox(sourceNode);
        preferredPos = {
          x: srcBox.x + srcBox.width + Math.max(56, this.minNodeGap * 2),
          y: srcBox.y,
        };
      } else if (options.worldPos) {
        preferredPos = { x: options.worldPos.x, y: options.worldPos.y };
      } else {
        preferredPos = { x: 120, y: 100 };
      }

      const node = global.GWCanvasNodeCards.buildNodeFromCatalog(spec, { position: preferredPos });
      node.position = this.resolveNonOverlappingPosition(node, preferredPos);
      this.nodes.push(node);

      if (sourceNode && node.kind !== 'scene_swimlane') {
        this.autoConnectCompatiblePorts(sourceNode, node);
      }

      this.selectSingleNode(node.entity_id);
      this.markDirty();
      this.render();
      return node;
    }

    autoConnectCompatiblePorts(sourceNode, targetNode) {
      const outPorts = Array.isArray(sourceNode.out_ports) ? sourceNode.out_ports : [];
      const inPorts = Array.isArray(targetNode.in_ports) ? targetNode.in_ports : [];
      for (const outP of outPorts) {
        for (const inP of inPorts) {
          if (portsCompatible(outP.data_type, inP.data_type)) {
            return this.addConnection(sourceNode.entity_id, outP.port_id, targetNode.entity_id, inP.port_id, outP.data_type || inP.data_type);
          }
        }
      }
      return null;
    }

    addConnection(fromNodeId, fromPortId, toNodeId, toPortId, dataType = 'DEFAULT') {
      if (!fromNodeId || !toNodeId || fromNodeId === toNodeId) return null;
      const duplicate = this.connections.some((c) => (
        (c.from_node || c.from) === fromNodeId
        && (c.to_node || c.to) === toNodeId
        && (c.from_port || '') === (fromPortId || '')
        && (c.to_port || '') === (toPortId || '')
      ));
      if (duplicate) return null;
      const capacityCheck = this.checkInputPortCapacity(toNodeId, toPortId);
      if (!capacityCheck.ok) {
        this.showTransientNotice(capacityCheck.message);
        return null;
      }
      if (capacityCheck.replaceExisting) {
        // QIN-780 修正：单条容量输入口再次连接时直接替换原连线（文本、首帧图像等默认端口一致）
        this.connections = this.connections.filter((c) => !(
          String(c.to_node || c.to || '') === String(toNodeId)
          && String(c.to_port || '') === String(toPortId || '')
        ));
        this.showTransientNotice(`输入端口「${capacityCheck.label}」只接收 1 条连线，已用新连线替换原连线`);
      }
      const conn = {
        connection_id: `conn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        from: fromNodeId,
        from_node: fromNodeId,
        from_port: fromPortId || 'out',
        to: toNodeId,
        to_node: toNodeId,
        to_port: toPortId || 'in',
        data_type: String(dataType || 'DEFAULT').toUpperCase(),
      };
      this.connections.push(conn);
      this.markDirty();
      this.renderWires();
      this.refreshPortCountBadges();
      if (this.portOrderState) this.refreshPortOrderPopover();
      return conn;
    }

    // ------------------------------------------------------------------
    // QIN-780：输入端口连线容量（默认 1；null 表示不限）与多图顺序
    // ------------------------------------------------------------------
    getInputPortCapacity(node, portId) {
      const pid = String(portId || '');
      if (!node || !pid) return null;
      const spec = this.findCatalogSpec(node.kind);
      const specPort = spec?.inputs?.find((p) => String(p.port_id) === pid);
      if (specPort) {
        return Object.prototype.hasOwnProperty.call(specPort, 'max_connections')
          ? normalizeMaxConnections(specPort.max_connections)
          : 1;
      }
      const nodePort = (Array.isArray(node.in_ports) ? node.in_ports : []).find((p) => String(p.port_id) === pid);
      // 返修：仅官方目录端口缺省容量 1；未知节点/历史自定义端口只有显式合法 max_connections 才限制，否则不限（与后端兼容策略一致）
      if (nodePort && Object.prototype.hasOwnProperty.call(nodePort, 'max_connections')) {
        const raw = nodePort.max_connections;
        if (raw === null) return null;
        const num = Number(raw);
        if (Number.isFinite(num) && num >= 1) return Math.floor(num);
      }
      return null;
    }

    countInputPortConnections(nodeId, portId) {
      return this.connections.filter((c) => (
        String(c.to_node || c.to || '') === String(nodeId)
        && String(c.to_port || '') === String(portId || '')
      )).length;
    }

    getInputPortConnections(nodeId, portId) {
      const entries = this.connections
        .filter((c) => (
          String(c.to_node || c.to || '') === String(nodeId)
          && String(c.to_port || '') === String(portId || '')
        ))
        .map((conn, idx) => {
          const sourceId = conn.from_node || conn.from;
          const source = this.nodes.find((n) => n.entity_id === sourceId);
          const sourceInfo = this.resolvePortSourceLabel(source, sourceId);
          return {
            conn,
            key: this.connectionKey(conn),
            order: idx + 1,
            sourceId,
            sourceTitle: sourceInfo.label,
            sourceBaseLabel: sourceInfo.baseLabel,
            sourceDetail: sourceInfo.detail,
            sourceShortId: sourceInfo.shortId,
            sourcePortLabel: (Array.isArray(source?.out_ports) ? source.out_ports : [])
              .find((p) => String(p.port_id) === String(conn.from_port || ''))?.name || conn.from_port || '',
          };
        });
      // 同名来源（如多张默认「图像素材」）追加稳定短 ID，保证顺序列表可区分具体节点
      const counts = new Map();
      entries.forEach((entry) => counts.set(entry.sourceTitle, (counts.get(entry.sourceTitle) || 0) + 1));
      entries.forEach((entry) => {
        if ((counts.get(entry.sourceTitle) || 0) > 1) {
          entry.sourceTitle = `${entry.sourceTitle} #${entry.sourceShortId}`;
        }
      });
      return entries;
    }

    getShortNodeId(sourceId) {
      const raw = String(sourceId || '').trim();
      if (!raw) return '';
      const tail = raw.split(/[-_:]/).filter(Boolean).pop() || raw;
      return tail.length >= 2 ? tail : raw;
    }

    resolvePortSourceLabel(source, sourceId) {
      const title = String(source?.title || sourceId || '未知来源');
      const params = source?.params && typeof source.params === 'object' ? source.params : {};
      const assetId = String(params.asset_id || source?.refs?.asset_id || '').trim();
      const asset = assetId
        ? (Array.isArray(this.projectAssets) ? this.projectAssets : []).find((item) => String(item?.asset_id || '') === assetId)
        : null;
      const rawPath = asset?.display_path || asset?.filename || params.display_path || '';
      const fileName = String(rawPath).split(/[\\/]/).filter(Boolean).pop() || '';
      const assetLabel = String(asset?.title || fileName || assetId || '').trim();
      const baseLabel = title;
      const isGenericAssetTitle = ['图像素材', '视频素材', '音频素材'].includes(title);
      // 返修：只给默认通用素材标题拼接素材名，自定义唯一标题保持原样
      const detail = assetLabel && assetLabel !== title && isGenericAssetTitle
        ? assetLabel
        : '';
      return {
        baseLabel,
        detail,
        label: detail ? `${baseLabel}（${detail}）` : baseLabel,
        shortId: this.getShortNodeId(sourceId),
      };
    }

    getInputPortCounts(node) {
      const counts = {};
      (Array.isArray(node?.in_ports) ? node.in_ports : []).forEach((port) => {
        const pid = String(port.port_id || '');
        if (pid) counts[pid] = this.countInputPortConnections(node.entity_id, pid);
      });
      return counts;
    }

    checkInputPortCapacity(nodeId, portId) {
      const node = this.nodes.find((n) => n.entity_id === String(nodeId));
      if (!node) return { ok: true, capacity: null, count: 0 };
      const capacity = this.getInputPortCapacity(node, portId);
      const count = this.countInputPortConnections(nodeId, portId);
      const port = (Array.isArray(node.in_ports) ? node.in_ports : []).find((p) => String(p.port_id) === String(portId));
      const label = port?.name || portId;
      if (capacity === null) return { ok: true, capacity, count, label };
      // 容量 1 的输入口：再次连接直接替换原连线，不再拦截
      if (capacity === 1) return { ok: true, capacity, count, label, replaceExisting: count >= 1 };
      if (count < capacity) return { ok: true, capacity, count, label };
      const verb = `最多接收 ${capacity} 条连线`;
      return {
        ok: false,
        capacity,
        count,
        label,
        message: `节点「${node.title || node.entity_id}」的输入端口「${label}」${verb}，请先删除原连线`,
      };
    }

    pruneOverCapacityConnections() {
      const counts = new Map();
      const kept = [];
      let dropped = 0;
      this.connections.forEach((conn) => {
        const toNodeId = conn.to_node || conn.to;
        const toPortId = conn.to_port || '';
        const node = this.nodes.find((n) => n.entity_id === toNodeId);
        const capacity = node && toPortId ? this.getInputPortCapacity(node, toPortId) : null;
        if (capacity === null) {
          kept.push(conn);
          return;
        }
        const key = `${toNodeId}::${toPortId}`;
        const nextCount = (counts.get(key) || 0) + 1;
        if (nextCount > capacity) {
          dropped += 1;
          return;
        }
        counts.set(key, nextCount);
        kept.push(conn);
      });
      if (dropped > 0) this.connections = kept;
      return dropped;
    }

    applyInputPortConnectionOrder(nodeId, portId, orderedKeys = []) {
      const keys = orderedKeys.map(String);
      if (!keys.length) return false;
      const groupKey = (conn) => `${conn.to_node || conn.to}::${conn.to_port || ''}`;
      const targetKey = `${nodeId}::${portId}`;
      const currentGroup = this.connections.filter((c) => groupKey(c) === targetKey);
      if (currentGroup.length !== keys.length) return false;
      const byKey = new Map(currentGroup.map((c) => [this.connectionKey(c), c]));
      if (keys.some((k) => !byKey.has(k))) return false;
      const ordered = keys.map((k) => byKey.get(k));
      let cursor = 0;
      let changed = false;
      const next = this.connections.map((conn) => {
        if (groupKey(conn) !== targetKey) return conn;
        const replacement = ordered[cursor];
        cursor += 1;
        if (replacement !== conn) changed = true;
        return replacement;
      });
      if (changed) this.connections = next;
      return changed;
    }

    refreshPortCountBadges() {
      if (!this.nodesLayerEl) return;
      this.nodesLayerEl.querySelectorAll('.canvas-workspace-node').forEach((nodeEl) => {
        const node = this.nodes.find((n) => n.entity_id === nodeEl.dataset?.nodeId);
        if (!node) return;
        const counts = this.getInputPortCounts(node);
        nodeEl.querySelectorAll('.port-item[data-port-type="in"]').forEach((portEl) => {
          const portId = String(portEl.dataset?.portId || '');
          const count = Number(counts[portId] || 0);
          const port = (Array.isArray(node.in_ports) ? node.in_ports : []).find((p) => String(p.port_id) === portId);
          const label = port?.name || portId;
          let badge = portEl.querySelector('.port-count-badge');
          if (count > 1) {
            if (!badge) {
              badge = document.createElement('button');
              badge.type = 'button';
              badge.className = 'port-count-badge';
              badge.addEventListener('mousedown', (e) => e.stopPropagation());
              badge.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                this.openPortOrderPopover(node, portId, badge);
              });
              portEl.appendChild(badge);
            }
            badge.setAttribute('data-port-order-trigger', 'true');
            badge.setAttribute('data-port-id', portId);
            badge.textContent = String(count);
            badge.setAttribute('title', '点击查看并拖动调整顺序');
            badge.setAttribute('aria-label', `${label}已连接 ${count} 个，点击调整顺序`);
          } else if (badge && badge.parentNode) {
            badge.parentNode.removeChild(badge);
          }
        });
      });
    }

    // Shift+长按左键/右键连线与多端口放大选择器
    // ------------------------------------------------------------------
    collectShiftWiringSources(primaryNode, primaryPort) {
      const primaryOut = Array.isArray(primaryNode?.out_ports) ? primaryNode.out_ports : [];
      const useSelection = Boolean(this.selectedNodeIds?.has?.(primaryNode?.entity_id)) && this.selectedNodeIds.size > 1;
      const ids = useSelection ? Array.from(this.selectedNodeIds) : [primaryNode.entity_id];
      const sources = [];
      const seen = new Set();
      ids.forEach((id) => {
        if (seen.has(id)) return;
        const node = this.nodes.find((n) => n.entity_id === id);
        if (!node || node.kind === 'scene_swimlane') return;
        const outPorts = Array.isArray(node.out_ports) ? node.out_ports : [];
        if (!outPorts.length) return;
        seen.add(id);
        sources.push({
          node,
          port: node.entity_id === primaryNode.entity_id ? primaryPort : outPorts[0],
        });
      });
      if (!seen.has(primaryNode.entity_id)) {
        sources.unshift({ node: primaryNode, port: primaryPort });
      }
      return sources;
    }

    resolveShiftTargetPort(sources, targetNode, targetSlot = 0) {
      const inPorts = Array.isArray(targetNode?.in_ports) ? targetNode.in_ports : [];
      if (!inPorts.length) return null;
      const list = Array.isArray(sources) && sources.length
        ? sources
        : [{ node: this.wiringState?.sourceNode, port: this.wiringState?.sourcePort }];
      const slotIdx = Math.max(0, Math.min(inPorts.length - 1, Number(targetSlot) || 0));
      const slotPort = inPorts[slotIdx] || inPorts[0];
      const pick = (candidates) => {
        if (!candidates.length) return null;
        let pool = candidates;
        if (list.length > 1) {
          const multi = candidates.filter((p) => {
            const cap = this.getInputPortCapacity(targetNode, p.port_id);
            return cap === null || cap > 1;
          });
          if (multi.length) pool = multi;
        }
        if (slotPort && pool.some((p) => String(p.port_id) === String(slotPort.port_id))) return slotPort;
        return pool[0];
      };
      const allCompatible = inPorts.filter((p) => list.every((entry) => portsCompatible(entry.port?.data_type, p.data_type)));
      if (allCompatible.length) return pick(allCompatible);
      const primaryPort = list[0]?.port || this.wiringState?.sourcePort;
      const primaryCompatible = inPorts.filter((p) => portsCompatible(primaryPort?.data_type, p.data_type));
      if (primaryCompatible.length) return pick(primaryCompatible);
      return slotPort || inPorts[0] || null;
    }

    areAllShiftSourcesSingleOutput(sources) {
      return (Array.isArray(sources) ? sources : []).every((entry) => {
        const outPorts = Array.isArray(entry?.node?.out_ports) ? entry.node.out_ports : [];
        return outPorts.length <= 1;
      });
    }

    startShiftWiring(sourceNode, e) {
      const outPorts = Array.isArray(sourceNode.out_ports) ? sourceNode.out_ports : [];
      if (!outPorts.length) return;
      const targetSlot = e.button === 2 ? 1 : 0; // 左键→第1输入口，右键→第2输入口
      const worldPt = this.clientToWorld(e.clientX, e.clientY);
      const sources = this.collectShiftWiringSources(sourceNode, outPorts[0]);

      this.cleanupWiringDom();
      this.wiringState = {
        mode: 'shift',
        sourceNode,
        sourcePort: outPorts[0],
        sources,
        sourceDirection: 'out',
        targetSlot,
        targetNode: null,
        targetPort: null,
        hoverPort: null,
        pointerWorld: worldPt,
        phase: outPorts.length > 1 ? 'pick_out' : 'dragging',
      };

      if (outPorts.length > 1) {
        this.showPortPicker('out', sourceNode, outPorts, 0, e.clientX, e.clientY, (pickedPort) => {
          if (!this.wiringState) return;
          this.wiringState.sourcePort = pickedPort;
          const primaryEntry = (this.wiringState.sources || []).find((entry) => entry.node.entity_id === sourceNode.entity_id);
          if (primaryEntry) primaryEntry.port = pickedPort;
          this.wiringState.phase = 'dragging';
          this.closePortPicker();
          this.renderWires();
        });
      }
      this.renderWires();
    }

    handleWiringHoverTarget(targetNode, clientX, clientY) {
      // QIN-780：多端口放大选择器只属于 Shift 整卡拖线；端口圆点直拖已精确到具体端口，不得再弹出选择器拦住落点
      if (!this.wiringState || this.wiringState.mode !== 'shift' || !targetNode) return;
      if (targetNode.entity_id === this.wiringState.sourceNode.entity_id) return;
      if (targetNode.kind === 'scene_swimlane') return;
      if (this.wiringState.targetNode?.entity_id === targetNode.entity_id) return;

      this.wiringState.targetNode = targetNode;
      const sources = Array.isArray(this.wiringState.sources) && this.wiringState.sources.length
        ? this.wiringState.sources
        : [{ node: this.wiringState.sourceNode, port: this.wiringState.sourcePort }];
      // 单独输出（或框选的均为单输出卡片）：按端口类型直接匹配目标输入口，不再弹选择卡
      if (this.areAllShiftSourcesSingleOutput(sources)) {
        this.wiringState.targetPort = this.resolveShiftTargetPort(sources, targetNode, this.wiringState.targetSlot);
        this.closePortPicker();
        this.renderWires();
        return;
      }
      const inPorts = Array.isArray(targetNode.in_ports) ? targetNode.in_ports : [];
      if (inPorts.length > 1) {
        const highlightIdx = Math.min(inPorts.length - 1, this.wiringState.targetSlot);
        this.showPortPicker('in', targetNode, inPorts, highlightIdx, clientX, clientY, (pickedPort) => {
          this.finishShiftWiring(targetNode, pickedPort);
        });
      }
    }

    finishShiftWiring(targetNode, explicitInPort = null) {
      if (!this.wiringState) return;
      const ws = this.wiringState;
      const { sourceNode, sourcePort, targetSlot } = ws;
      const sources = Array.isArray(ws.sources) && ws.sources.length
        ? ws.sources
        : [{ node: sourceNode, port: sourcePort }];
      if (targetNode && targetNode.entity_id !== sourceNode.entity_id) {
        const inPorts = Array.isArray(targetNode.in_ports) ? targetNode.in_ports : [];
        let pickedIn = explicitInPort || null;
        if (!pickedIn) {
          if (this.areAllShiftSourcesSingleOutput(sources) || inPorts.length <= 1) {
            pickedIn = this.resolveShiftTargetPort(sources, targetNode, targetSlot);
          } else {
            pickedIn = inPorts[Math.min(inPorts.length - 1, targetSlot)] || inPorts[0];
          }
        }
        if (pickedIn) {
          let connected = 0;
          let blocked = null;
          sources.forEach((entry) => {
            const srcNode = entry?.node;
            const srcPort = entry?.port;
            if (!srcNode || !srcPort || srcNode.entity_id === targetNode.entity_id) return;
            const check = this.canConnectPorts(srcNode, srcPort, 'out', targetNode, pickedIn, 'in');
            if (!check.ok) {
              if (!blocked) blocked = check;
              return;
            }
            const conn = this.addConnection(check.outNodeId, check.outPortId, check.inNodeId, check.inPortId, check.dataType);
            if (conn) connected += 1;
          });
          if (blocked) {
            if (blocked.reason === 'type') this.showTransientNotice('端口类型不兼容，无法连线');
            else if (blocked.reason === 'self') this.showTransientNotice('不能连接同一节点');
            else if (blocked.reason === 'capacity') this.showTransientNotice(blocked.message || '该输入端口容量已满');
          } else if (connected > 1) {
            const label = pickedIn.name || pickedIn.port_id;
            const cap = this.getInputPortCapacity(targetNode, pickedIn.port_id);
            if (cap === 1) {
              this.showTransientNotice(`输入端口「${label}」只接收 1 条连线，已用最后一个节点替换原连线`);
            } else {
              this.showTransientNotice(`已批量连接 ${connected} 个节点到「${label}」`);
            }
          }
        }
      }
      this.wiringState = null;
      this.closePortPicker();
      this.cleanupWiringDom();
      this.renderWires();
    }

    // ------------------------------------------------------------------
    // QIN-780：端口圆点直接拖线（输出→输入、输入→输出双向），保留 Shift 拖线
    // ------------------------------------------------------------------
    getPortWorldPoint(node, direction, portId) {
      // QIN-780 修正：优先取真实端口圆点（.port-dot）中心换算到世界坐标，
      // 保证连线端点吸附到蓝色/绿色圆点本身，而不是卡片边框或估算行高。
      const nodeEl = this.nodesLayerEl?.querySelector?.(`[data-node-id="${escapeSelector(node.entity_id)}"]`);
      if (nodeEl) {
        const items = Array.from(nodeEl.querySelectorAll?.(`.port-item[data-port-type="${direction}"]`) || []);
        const ports = Array.isArray(direction === 'in' ? node.in_ports : node.out_ports)
          ? (direction === 'in' ? node.in_ports : node.out_ports)
          : [];
        const idx = Math.max(0, ports.findIndex((p) => String(p.port_id) === String(portId)));
        const portEl = items.find((el) => String(el.dataset?.portId) === String(portId)) || items[idx] || null;
        const dotEl = portEl?.querySelector?.('.port-dot') || portEl;
        const dotRect = dotEl?.getBoundingClientRect?.();
        const stageRect = this.stageEl?.getBoundingClientRect?.();
        // 仅接受真实尺寸的圆点（9px 左右）；迷你 DOM/未布局环境回退静态估算
        if (dotRect && stageRect && dotRect.width > 0 && dotRect.height > 0 && dotRect.width <= 40 && dotRect.height <= 40) {
          const zoom = Number(this.zoom) || 1;
          return {
            x: (dotRect.left + dotRect.width / 2 - stageRect.left - (Number(this.panX) || 0)) / zoom,
            y: (dotRect.top + dotRect.height / 2 - stageRect.top - (Number(this.panY) || 0)) / zoom,
          };
        }
      }
      const box = this.getNodeBox(node);
      const ports = Array.isArray(direction === 'in' ? node.in_ports : node.out_ports)
        ? (direction === 'in' ? node.in_ports : node.out_ports)
        : [];
      const idx = Math.max(0, ports.findIndex((p) => String(p.port_id) === String(portId)));
      return {
        x: direction === 'in' ? box.x : box.x + box.width,
        y: box.y + 44 + idx * 22,
      };
    }

    startPortWiring(sourceNode, portEl, e) {
      if (!this.isCanvasActive() || !sourceNode || !portEl) return false;
      const direction = portEl.dataset?.portType === 'in' ? 'in' : 'out';
      const ports = Array.isArray(direction === 'in' ? sourceNode.in_ports : sourceNode.out_ports)
        ? (direction === 'in' ? sourceNode.in_ports : sourceNode.out_ports)
        : [];
      const portId = portEl.dataset?.portId || '';
      const sourcePort = ports.find((p) => String(p.port_id) === String(portId))
        || ports[Number(portEl.dataset?.portIndex) || 0]
        || null;
      if (!sourcePort) return false;

      this.closePortPicker();
      this.cleanupWiringDom();
      this.selectedConnectionId = null;
      this.wiringState = {
        mode: 'port',
        sourceNode,
        sourcePort,
        sourceDirection: direction,
        targetSlot: 0,
        targetNode: null,
        hoverPort: null,
        pointerWorld: this.clientToWorld(e.clientX, e.clientY),
        phase: 'dragging',
      };
      this.refreshPortWiringHighlights();
      this.renderWires();
      return true;
    }

    resolvePortDrop(portEl) {
      if (!portEl || typeof portEl.closest !== 'function') return null;
      const nodeEl = portEl.closest('.canvas-workspace-node');
      const nodeId = nodeEl?.dataset?.nodeId;
      const node = nodeId ? this.nodes.find((n) => n.entity_id === nodeId) : null;
      if (!node) return null;
      const direction = portEl.dataset?.portType === 'in' ? 'in' : 'out';
      const ports = Array.isArray(direction === 'in' ? node.in_ports : node.out_ports)
        ? (direction === 'in' ? node.in_ports : node.out_ports)
        : [];
      const portId = portEl.dataset?.portId || '';
      const port = ports.find((p) => String(p.port_id) === String(portId)) || null;
      return { node, direction, port };
    }

    canConnectPorts(sourceNode, sourcePort, sourceDirection, targetNode, targetPort, targetDirection) {
      if (!sourceNode || !sourcePort || !targetNode || !targetPort) return { ok: false, reason: 'empty' };
      if (targetNode.entity_id === sourceNode.entity_id) return { ok: false, reason: 'self' };
      if (targetDirection === sourceDirection) return { ok: false, reason: 'direction' };
      const outNode = sourceDirection === 'out' ? sourceNode : targetNode;
      const outPort = sourceDirection === 'out' ? sourcePort : targetPort;
      const inNode = sourceDirection === 'out' ? targetNode : sourceNode;
      const inPort = sourceDirection === 'out' ? targetPort : sourcePort;
      if (!portsCompatible(outPort?.data_type, inPort?.data_type)) return { ok: false, reason: 'type' };
      const capacityCheck = this.checkInputPortCapacity(inNode.entity_id, inPort.port_id);
      if (!capacityCheck.ok) {
        return { ok: false, reason: 'capacity', message: capacityCheck.message };
      }
      return {
        ok: true,
        outNodeId: outNode.entity_id,
        outPortId: outPort.port_id,
        inNodeId: inNode.entity_id,
        inPortId: inPort.port_id,
        dataType: outPort.data_type || inPort.data_type,
      };
    }

    refreshPortWiringHighlights() {
      if (!this.nodesLayerEl) return;
      this.nodesLayerEl.querySelectorAll('.port-item').forEach((el) => {
        el.classList.remove('is-port-wiring-source', 'is-port-drop-candidate', 'is-port-drop-target', 'is-port-drop-incompatible');
      });
      const ws = this.wiringState;
      if (!ws || ws.mode !== 'port' || !ws.sourceNode || !ws.sourcePort) return;
      const srcNodeEl = this.nodesLayerEl.querySelector(`[data-node-id="${escapeSelector(ws.sourceNode.entity_id)}"]`);
      const srcPortId = String(ws.sourcePort?.port_id || '');
      // 返修：按实际拖线 port_id 精确定位源端口行，多输出节点不能只取同方向首个端口
      const srcPortEl = srcNodeEl?.querySelector?.(
        `.port-item[data-port-type="${ws.sourceDirection}"][data-port-id="${escapeSelector(srcPortId)}"]`
      );
      srcPortEl?.classList?.add('is-port-wiring-source');
      const wantDirection = ws.sourceDirection === 'out' ? 'in' : 'out';
      this.nodesLayerEl.querySelectorAll(`[data-port-type="${wantDirection}"]`).forEach((portEl) => {
        const info = this.resolvePortDrop(portEl);
        if (!info || !info.port) return;
        const check = this.canConnectPorts(ws.sourceNode, ws.sourcePort, ws.sourceDirection, info.node, info.port, info.direction);
        if (check.ok) portEl.classList.add('is-port-drop-candidate');
      });
    }

    updatePortWiringHover(e) {
      const ws = this.wiringState;
      if (!ws || ws.mode !== 'port' || !this.nodesLayerEl) return;
      this.nodesLayerEl.querySelectorAll('.port-item.is-port-drop-target, .port-item.is-port-drop-incompatible').forEach((el) => {
        el.classList.remove('is-port-drop-target', 'is-port-drop-incompatible');
      });
      ws.hoverPort = null;
      const portEl = e?.target?.closest?.('.port-item');
      if (!portEl) return;
      const info = this.resolvePortDrop(portEl);
      if (!info || !info.port) return;
      const check = this.canConnectPorts(ws.sourceNode, ws.sourcePort, ws.sourceDirection, info.node, info.port, info.direction);
      if (check.ok) {
        portEl.classList.add('is-port-drop-target');
        ws.hoverPort = {
          nodeId: info.node.entity_id,
          direction: info.direction,
          portId: info.port.port_id,
          compatible: true,
        };
      } else {
        portEl.classList.add('is-port-drop-incompatible');
      }
    }

    cleanupWiringDom() {
      this.nodesLayerEl?.querySelectorAll?.('.port-item').forEach((el) => {
        el.classList.remove('is-port-wiring-source', 'is-port-drop-candidate', 'is-port-drop-target', 'is-port-drop-incompatible');
      });
    }

    cancelWiring() {
      if (!this.wiringState) return false;
      this.wiringState = null;
      this.closePortPicker();
      this.cleanupWiringDom();
      this.renderWires();
      return true;
    }

    resolveDropCandidate(e) {
      const ws = this.wiringState;
      if (!ws || ws.mode !== 'port') return null;
      const portEl = e?.target?.closest?.('.port-item') || null;
      if (portEl) {
        const info = this.resolvePortDrop(portEl);
        if (info && info.port) return info;
      }
      // 落在目标卡片空白处时按方向找首个类型兼容端口兜底
      const nodeEl = e?.target?.closest?.('.canvas-workspace-node') || null;
      const nodeId = nodeEl?.dataset?.nodeId;
      const targetNode = nodeId ? this.nodes.find((n) => n.entity_id === nodeId) : null;
      if (!targetNode || targetNode.entity_id === ws.sourceNode.entity_id) return null;
      const wantDirection = ws.sourceDirection === 'out' ? 'in' : 'out';
      const ports = Array.isArray(wantDirection === 'in' ? targetNode.in_ports : targetNode.out_ports)
        ? (wantDirection === 'in' ? targetNode.in_ports : targetNode.out_ports)
        : [];
      const compatible = ports.find((cand) => {
        const check = this.canConnectPorts(ws.sourceNode, ws.sourcePort, ws.sourceDirection, targetNode, cand, wantDirection);
        return check.ok;
      });
      if (!compatible) return null;
      return { node: targetNode, direction: wantDirection, port: compatible };
    }

    finishPortWiring(targetNode, targetPort, targetDirection) {
      const ws = this.wiringState;
      if (!ws || ws.mode !== 'port') return false;
      this.wiringState = null;
      this.cleanupWiringDom();
      if (!targetNode || !targetPort || !targetDirection) {
        this.renderWires();
        return false;
      }
      const check = this.canConnectPorts(ws.sourceNode, ws.sourcePort, ws.sourceDirection, targetNode, targetPort, targetDirection);
      if (!check.ok) {
        if (check.reason === 'type') this.showTransientNotice('端口类型不兼容，无法连线');
        else if (check.reason === 'self') this.showTransientNotice('不能连接同一节点');
        else if (check.reason === 'capacity') this.showTransientNotice(check.message || '该输入端口只接收 1 条连线，请先删除原连线');
        this.renderWires();
        return false;
      }
      const conn = this.addConnection(check.outNodeId, check.outPortId, check.inNodeId, check.inPortId, check.dataType);
      if (!conn) this.showTransientNotice('已存在相同连线');
      this.renderWires();
      return Boolean(conn);
    }

    // ------------------------------------------------------------------
    // QIN-780：连线命中、选中与点击/按键删除
    // ------------------------------------------------------------------
    connectionKey(conn) {
      if (!conn) return '';
      if (conn.connection_id) return String(conn.connection_id);
      return `${conn.from_node || conn.from || ''}->${conn.to_node || conn.to || ''}:${conn.from_port || ''}->${conn.to_port || ''}`;
    }

    onWiresMouseDown(e) {
      if (!this.isCanvasActive()) return;
      if (this.spaceHeld) return;
      if (e.target?.closest?.('.wire-group')) {
        e.stopPropagation?.();
      }
    }

    onWiresClick(e) {
      if (!this.isCanvasActive()) return;
      if (this.spaceHeld || this.suppressWireClick) return;
      const deleteEl = e.target?.closest?.('[data-wire-delete-id]');
      if (deleteEl) {
        e.stopPropagation?.();
        this.deleteConnectionByKey(deleteEl.dataset?.wireDeleteId || '');
        return;
      }
      const group = e.target?.closest?.('.wire-group');
      if (group) {
        e.stopPropagation?.();
        this.selectConnection(group.dataset?.connectionId || '');
      }
    }

    selectConnection(connKey) {
      if (!connKey) return;
      const next = this.selectedConnectionId === connKey ? null : connKey;
      this.selectedConnectionId = next;
      if (next) {
        this.selectedNodeIds.clear();
        this.selectedNodeId = null;
        this.syncNodeSelectionClasses();
      }
      this.renderWires();
    }

    deleteConnectionByKey(connKey) {
      if (!connKey) return false;
      const before = this.connections.length;
      this.connections = this.connections.filter((c) => this.connectionKey(c) !== connKey);
      if (this.connections.length === before) return false;
      if (this.selectedConnectionId === connKey) this.selectedConnectionId = null;
      this.markDirty();
      this.renderWires();
      this.refreshPortCountBadges();
      if (this.portOrderState) this.refreshPortOrderPopover();
      return true;
    }

    syncNodeSelectionClasses() {
      this.nodesLayerEl?.querySelectorAll?.('.canvas-workspace-node').forEach((el) => {
        el.classList.toggle('selected', this.selectedNodeIds.has(el.dataset.nodeId));
      });
    }

    showTransientNotice(text) {
      if (!this.stageEl) return;
      if (!this.wireNoticeEl || !this.wireNoticeEl.isConnected) {
        this.wireNoticeEl = document.createElement('div');
        this.wireNoticeEl.className = 'gw-canvas-notice';
        this.wireNoticeEl.setAttribute('role', 'status');
        this.wireNoticeEl.dataset.canvasNotice = 'true';
        this.wireNoticeEl.hidden = true;
        this.stageEl.appendChild(this.wireNoticeEl);
      }
      this.wireNoticeEl.textContent = String(text || '');
      this.wireNoticeEl.hidden = false;
      if (this.wireNoticeTimer) clearTimeout(this.wireNoticeTimer);
      this.wireNoticeTimer = setTimeout(() => {
        if (this.wireNoticeEl) this.wireNoticeEl.hidden = true;
      }, 2200);
    }

    toggleHelpPanel(force) {
      if (!this.helpPanelEl) return;
      const next = force === undefined ? Boolean(this.helpPanelEl.hidden) : Boolean(force);
      this.helpPanelEl.hidden = !next;
      this.helpBtnEl?.setAttribute?.('aria-expanded', String(next));
    }

    showPortPicker(direction, node, ports, highlightIdx, clientX, clientY, onPick) {
      this.closePortPicker();
      const picker = document.createElement('div');
      picker.className = 'gw-canvas-port-picker';
      picker.dataset.portPicker = direction;
      picker.dataset.nodeId = node.entity_id;
      picker.style.left = `${Math.max(12, Math.round(clientX + 12))}px`;
      picker.style.top = `${Math.max(12, Math.round(clientY - 12))}px`;

      const title = direction === 'out' ? `选择输出端口 · ${node.title || node.entity_id}` : `选择输入端口 · ${node.title || node.entity_id}`;
      picker.innerHTML = `
        <div class="gw-canvas-port-picker-title">${escapeHtml(title)}</div>
        <div class="gw-canvas-port-picker-list">
          ${ports.map((p, idx) => {
            const color = PORT_COLORS[String(p.data_type || 'DEFAULT').toUpperCase()] || PORT_COLORS.DEFAULT;
            return `
              <button type="button" class="gw-canvas-port-picker-btn${idx === highlightIdx ? ' is-highlighted' : ''}" data-pick-port-idx="${idx}">
                <span class="gw-canvas-port-picker-dot" style="background:${color};"></span>
                <span class="gw-canvas-port-picker-name">${escapeHtml(p.name || p.port_id)}</span>
                <span class="gw-canvas-port-picker-type">${escapeHtml(p.data_type || 'ANY')}</span>
              </button>
            `;
          }).join('')}
        </div>
      `;

      picker.addEventListener('mousedown', (e) => e.stopPropagation());
      picker.querySelectorAll('[data-pick-port-idx]').forEach((btn) => {
        const idx = Number(btn.dataset.pickPortIdx);
        const handler = (e) => {
          e.preventDefault();
          e.stopPropagation();
          onPick(ports[idx]);
        };
        btn.addEventListener('click', handler);
        btn.addEventListener('mouseup', handler);
      });

      document.body.appendChild(picker);
      this.portPickerEl = picker;
    }

    closePortPicker() {
      if (this.portPickerEl && this.portPickerEl.parentNode) {
        this.portPickerEl.parentNode.removeChild(this.portPickerEl);
      }
      this.portPickerEl = null;
    }

    // ------------------------------------------------------------------
    // QIN-780：多图端口数量徽标、顺序弹层与上下拖动调序
    // ------------------------------------------------------------------
    openPortOrderPopover(node, portId, triggerEl) {
      if (!node || !portId) return;
      const same = this.portOrderState
        && this.portOrderState.nodeId === node.entity_id
        && this.portOrderState.portId === portId;
      if (same && this.portOrderPopoverEl) {
        this.closePortOrderPopover();
        return;
      }
      this.closePortOrderPopover();
      const entries = this.getInputPortConnections(node.entity_id, portId);
      if (entries.length <= 1) return;
      const popover = document.createElement('div');
      popover.className = 'gw-canvas-port-order-popover';
      popover.setAttribute('role', 'dialog');
      popover.setAttribute('aria-label', '调整输入顺序');
      // 由画布自行处理外部点击/拖拽与 Esc，避免全局 FloatingDismissal 的 pointerdown 捕获拦截列表项 mousedown 拖拽
      popover.setAttribute('data-floating-dismiss', 'none');
      popover.setAttribute('data-floating-escape', 'none');
      popover.setAttribute('data-floating-kind', 'popover');
      popover.setAttribute('data-floating-content', 'self');
      popover.addEventListener('mousedown', (e) => e.stopPropagation());
      popover.addEventListener('dragstart', (e) => e.preventDefault());
      // 捕获阶段优先开始拖动，避免弹层内子元素或全局处理器截断列表项事件
      popover.addEventListener('pointerdown', (e) => {
        const row = e.target?.closest?.('.gw-canvas-port-order-item');
        if (row) this.startPortOrderDrag(e, row);
      }, true);
      document.body.appendChild(popover);
      this.portOrderPopoverEl = popover;
      this.portOrderState = { nodeId: node.entity_id, portId, triggerEl };
      if (!this.portOrderEscHandler) {
        this.portOrderEscHandler = (e) => {
          if (e.key !== 'Escape' || !this.portOrderState) return;
          e.preventDefault?.();
          e.stopPropagation?.();
          e.stopImmediatePropagation?.();
          this.closePortOrderPopover();
        };
        window.addEventListener('keydown', this.portOrderEscHandler, true);
      }
      this.renderPortOrderPopoverContent();
      const rect = triggerEl?.getBoundingClientRect?.();
      if (rect) {
        popover.style.left = `${Math.max(8, Math.round(rect.left || 0))}px`;
        popover.style.top = `${Math.max(8, Math.round((rect.bottom ?? rect.top ?? 0) + 6))}px`;
      }
    }

    renderPortOrderPopoverContent() {
      const state = this.portOrderState;
      const popover = this.portOrderPopoverEl;
      if (!state || !popover) return;
      const entries = this.getInputPortConnections(state.nodeId, state.portId);
      if (entries.length <= 1) {
        this.closePortOrderPopover();
        return;
      }
      const node = this.nodes.find((n) => n.entity_id === state.nodeId);
      const port = (Array.isArray(node?.in_ports) ? node.in_ports : [])
        .find((p) => String(p.port_id) === String(state.portId));
      const portLabel = port?.name || state.portId;
      popover.innerHTML = `
        <div class="gw-canvas-port-order-title">${escapeHtml(node?.title || state.nodeId)} · ${escapeHtml(portLabel)} 顺序（${entries.length}）</div>
        <div class="gw-canvas-port-order-hint">按住列表项上下拖动调整顺序，连线序号同步更新</div>
        <div class="gw-canvas-port-order-list">
          ${entries.map((entry) => `
            <div class="gw-canvas-port-order-item" data-order-key="${escapeHtml(entry.key)}" data-order-index="${entry.order}" title="按住上下拖动调整顺序">
              <span class="gw-canvas-port-order-grip" aria-hidden="true">⋮⋮</span>
              <span class="gw-canvas-port-order-index">${entry.order}</span>
              <span class="gw-canvas-port-order-source">${escapeHtml(entry.sourceTitle)}${entry.sourcePortLabel ? `<span class="gw-canvas-port-order-port"> · ${escapeHtml(entry.sourcePortLabel)}</span>` : ''}</span>
            </div>
          `).join('')}
        </div>
      `;
      popover.querySelectorAll('.gw-canvas-port-order-item').forEach((row) => {
        row.addEventListener('mousedown', (e) => this.startPortOrderDrag(e, row));
      });
    }

    refreshPortOrderPopover() {
      if (!this.portOrderState || !this.portOrderPopoverEl || this.portOrderDrag) return;
      this.renderPortOrderPopoverContent();
    }

    closePortOrderPopover() {
      if (this.portOrderEscHandler) {
        window.removeEventListener?.('keydown', this.portOrderEscHandler, true);
        this.portOrderEscHandler = null;
      }
      if (this.portOrderDrag) {
        this.unbindPortOrderDragListeners(this.portOrderDrag);
        const ghost = this.portOrderDrag.ghost;
        if (ghost?.parentNode) {
          try { ghost.parentNode.removeChild?.(ghost); } catch (_) { /* 已移除忽略 */ }
        }
        this.portOrderDrag = null;
      }
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('.gw-canvas-port-order-ghost').forEach((ghostEl) => {
          if (ghostEl?.parentNode) {
            try { ghostEl.parentNode.removeChild?.(ghostEl); } catch (_) { /* 已移除忽略 */ }
          }
        });
      }
      if (this.portOrderPopoverEl?.parentNode) {
        this.portOrderPopoverEl.parentNode.removeChild(this.portOrderPopoverEl);
      }
      this.portOrderPopoverEl = null;
      this.portOrderState = null;
    }

    bindPortOrderDragListeners(drag) {
      const targets = [window, document];
      const moveTypes = ['mousemove', 'pointermove'];
      const upTypes = ['mouseup', 'pointerup', 'pointercancel'];
      drag.boundListeners = [];
      const bind = (target) => {
        if (!target?.addEventListener) return;
        moveTypes.forEach((type) => {
          target.addEventListener(type, drag.moveHandler, true);
          drag.boundListeners.push({ target, type, handler: drag.moveHandler });
        });
        upTypes.forEach((type) => {
          target.addEventListener(type, drag.upHandler, true);
          drag.boundListeners.push({ target, type, handler: drag.upHandler });
        });
      };
      targets.forEach(bind);
      // 指针捕获后事件会直接派发到被拖行，补充行级监听以兼容屏蔽冒泡的宿主环境
      bind(drag.row);
    }

    unbindPortOrderDragListeners(drag) {
      (drag?.boundListeners || []).forEach(({ target, type, handler }) => {
        target?.removeEventListener?.(type, handler, true);
      });
      if (drag) drag.boundListeners = [];
    }

    prefersReducedMotion() {
      try {
        return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
      } catch (_) {
        return false;
      }
    }

    createPortOrderGhost(drag, e) {
      const row = drag?.row;
      if (!row || typeof row.getBoundingClientRect !== 'function' || typeof row.cloneNode !== 'function') return;
      let rect;
      try { rect = row.getBoundingClientRect(); } catch (_) { return; }
      if (!rect || !(rect.width > 0) || !(rect.height > 0)) return;
      const doc = row.ownerDocument || (typeof document !== 'undefined' ? document : null);
      if (!doc?.body || typeof doc.body.appendChild !== 'function') return;
      let ghost;
      try { ghost = row.cloneNode(true); } catch (_) { return; }
      if (!ghost) return;
      ghost.className = 'gw-canvas-port-order-ghost';
      ghost.removeAttribute?.('data-order-key');
      ghost.removeAttribute?.('data-order-index');
      try {
        ghost.style.position = 'fixed';
        ghost.style.left = `${Math.round(rect.left)}px`;
        ghost.style.top = `${Math.round(rect.top)}px`;
        ghost.style.width = `${Math.round(rect.width)}px`;
        ghost.style.height = `${Math.round(rect.height)}px`;
        ghost.style.margin = '0';
        ghost.style.zIndex = '990';
      } catch (_) { /* 无内联样式宿主忽略 */ }
      try { doc.body.appendChild(ghost); } catch (_) { return; }
      drag.ghost = ghost;
      const pointerY = Number(e?.clientY);
      drag.ghostOffsetY = Number.isFinite(pointerY) ? pointerY - rect.top : rect.height / 2;
      const lift = () => ghost.classList?.add?.('is-lifted');
      const raf = (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function')
        ? window.requestAnimationFrame.bind(window)
        : null;
      if (this.prefersReducedMotion() || !raf) lift();
      else raf(lift);
    }

    animatePortOrderShift(rows, beforeTops, dragged) {
      if (this.prefersReducedMotion()) return;
      rows.forEach((row) => {
        if (row === dragged) return;
        const beforeTop = beforeTops.get(row);
        const afterTop = row.offsetTop;
        if (!Number.isFinite(beforeTop) || !Number.isFinite(afterTop) || beforeTop === afterTop) return;
        const delta = beforeTop - afterTop;
        row.style.transition = 'none';
        row.style.transform = `translateY(${delta}px)`;
        // 强制回流后恢复 CSS 过渡，让兄弟行平滑滑到新槽位
        void row.offsetHeight;
        row.style.transition = '';
        row.style.transform = '';
      });
    }

    startPortOrderDrag(e, row) {
      if (!e || (e.button != null && e.button !== 0) || !row) return;
      if (this.portOrderDrag) return;
      e.preventDefault?.();
      e.stopPropagation?.();
      const drag = {
        row,
        key: row.dataset?.orderKey || '',
        changed: false,
        pointerId: e.pointerId ?? null,
        moveHandler: null,
        upHandler: null,
        boundListeners: [],
        ghost: null,
        ghostOffsetY: 0,
      };
      if (drag.pointerId != null && typeof row.setPointerCapture === 'function') {
        try { row.setPointerCapture(drag.pointerId); } catch (_) { /* 指针已释放时忽略 */ }
      }
      drag.moveHandler = (ev) => this.handlePortOrderDragMove(ev);
      drag.upHandler = () => this.finishPortOrderDrag();
      row.classList?.add?.('is-dragging');
      this.portOrderDrag = drag;
      this.portOrderPopoverEl?.classList?.add?.('is-sorting');
      this.createPortOrderGhost(drag, e);
      this.bindPortOrderDragListeners(drag);
    }

    handlePortOrderDragMove(e) {
      const drag = this.portOrderDrag;
      const popover = this.portOrderPopoverEl;
      if (!drag || !popover) return;
      const clientY = Number(e?.clientY);
      if (!Number.isFinite(clientY)) return;
      e?.preventDefault?.();
      if (drag.ghost) {
        const offsetY = Number.isFinite(drag.ghostOffsetY) ? drag.ghostOffsetY : 0;
        drag.ghost.style.top = `${Math.round(clientY - offsetY)}px`;
      }
      const list = popover.querySelector('.gw-canvas-port-order-list');
      if (!list) return;
      const rows = Array.from(list.querySelectorAll('.gw-canvas-port-order-item'));
      if (rows.length < 2) return;
      const dragged = drag.row;
      const currentIndex = rows.indexOf(dragged);
      if (currentIndex < 0) return;
      const beforeTops = new Map();
      rows.forEach((row) => {
        if (Number.isFinite(row.offsetTop)) beforeTops.set(row, row.offsetTop);
      });
      let insertBeforeRow = null;
      for (const row of rows) {
        if (row === dragged) continue;
        const rect = row.getBoundingClientRect?.() || { top: 0, height: 0 };
        if (!rect.height) continue;
        if (clientY < rect.top + rect.height / 2) {
          insertBeforeRow = row;
          break;
        }
      }
      const rawTarget = insertBeforeRow ? rows.indexOf(insertBeforeRow) : rows.length;
      const targetIndex = rawTarget > currentIndex ? rawTarget - 1 : rawTarget;
      if (targetIndex === currentIndex) return;
      if (insertBeforeRow) list.insertBefore(dragged, insertBeforeRow);
      else list.appendChild(dragged);
      const nextRows = Array.from(list.querySelectorAll('.gw-canvas-port-order-item'));
      this.animatePortOrderShift(nextRows, beforeTops, dragged);
      nextRows.forEach((row, idx) => {
        row.dataset.orderIndex = String(idx + 1);
        const indexEl = row.querySelector('.gw-canvas-port-order-index');
        if (indexEl) indexEl.textContent = String(idx + 1);
      });
      if (drag.ghost) {
        const draggedOrder = nextRows.indexOf(dragged) + 1;
        const ghostIndex = drag.ghost.querySelector?.('.gw-canvas-port-order-index');
        if (ghostIndex && draggedOrder > 0) ghostIndex.textContent = String(draggedOrder);
      }
      const orderedKeys = nextRows.map((row) => row.dataset?.orderKey || '').filter(Boolean);
      const changed = this.applyInputPortConnectionOrder(
        this.portOrderState?.nodeId,
        this.portOrderState?.portId,
        orderedKeys
      );
      if (changed) {
        drag.changed = true;
        this.markDirty();
        this.renderWires();
      }
    }

    finishPortOrderDrag() {
      const drag = this.portOrderDrag;
      if (!drag) return;
      this.unbindPortOrderDragListeners(drag);
      if (drag.pointerId != null && typeof drag.row?.releasePointerCapture === 'function') {
        try { drag.row.releasePointerCapture(drag.pointerId); } catch (_) { /* 捕获已结束时忽略 */ }
      }
      this.portOrderPopoverEl?.classList?.remove?.('is-sorting');
      drag.row?.classList?.remove?.('is-dragging');
      const ghost = drag.ghost;
      if (ghost) {
        let targetRect = null;
        try { targetRect = drag.row?.getBoundingClientRect?.(); } catch (_) { targetRect = null; }
        const removeGhost = () => {
          if (!ghost.parentNode) return;
          try { ghost.parentNode.removeChild?.(ghost); } catch (_) { /* 已移除忽略 */ }
        };
        if (targetRect && targetRect.width > 0 && !this.prefersReducedMotion() && typeof setTimeout === 'function') {
          try {
            ghost.style.left = `${Math.round(targetRect.left)}px`;
            ghost.style.top = `${Math.round(targetRect.top)}px`;
            ghost.style.width = `${Math.round(targetRect.width)}px`;
            ghost.style.height = `${Math.round(targetRect.height)}px`;
            ghost.classList?.remove?.('is-lifted');
          } catch (_) { /* 无样式宿主忽略 */ }
          setTimeout(removeGhost, 140);
        } else {
          removeGhost();
        }
      }
      const changed = Boolean(drag.changed);
      this.portOrderDrag = null;
      if (changed) {
        this.markDirty();
        this.renderWires();
        this.refreshPortCountBadges();
      }
    }

    // ------------------------------------------------------------------
    // 删除节点、Ctrl+G 打组与 Shift+G 解组
    // ------------------------------------------------------------------
    deleteSelectedNodes() {
      if (!this.selectedNodeIds.size) return;
      const doomed = new Set(this.selectedNodeIds);
      this.nodes = this.nodes.filter((n) => !doomed.has(n.entity_id));
      this.connections = this.connections.filter((c) => (
        !doomed.has(c.from_node || c.from) && !doomed.has(c.to_node || c.to)
      ));
      // 同步清理泳道成员引用
      this.nodes.forEach((n) => {
        if (n.kind === 'scene_swimlane' && Array.isArray(n.params?.member_ids)) {
          n.params.member_ids = n.params.member_ids.filter((id) => !doomed.has(id));
        }
      });
      this.selectedNodeId = null;
      this.selectedNodeIds.clear();
      this.selectedConnectionId = null;
      this.recomputeAllSwimlaneBounds();
      this.markDirty();
      this.render();
    }

    groupSelectedNodes() {
      const memberIds = Array.from(this.selectedNodeIds).filter((id) => {
        const n = this.nodes.find((item) => item.entity_id === id);
        return n && n.kind !== 'scene_swimlane';
      });
      if (memberIds.length < 2) return null;

      const spec = this.findCatalogSpec('scene_swimlane') || {
        kind: 'scene_swimlane',
        category: 'group_export',
        label_zh: '场次泳道编组',
        icon_key: 'scene-swimlane',
        inputs: [{ port_id: 'in', label: '编组输入', data_type: 'TEXT' }],
        outputs: [{ port_id: 'out', label: '编组输出', data_type: 'TEXT' }],
        default_params: { scene_code: 'SC01', label: '场次 01', member_ids: [] },
      };

      const existingCount = this.nodes.filter((n) => n.kind === 'scene_swimlane').length;
      const sceneCode = `SC${String(existingCount + 1).padStart(2, '0')}`;
      const groupNode = global.GWCanvasNodeCards.buildNodeFromCatalog(spec, {
        title: `场次泳道 ${sceneCode}`,
        params: {
          scene_code: sceneCode,
          label: `场次 ${String(existingCount + 1).padStart(2, '0')}`,
          member_ids: memberIds,
        },
      });

      this.nodes.unshift(groupNode);
      this.recomputeSwimlaneBounds(groupNode);
      this.selectSingleNode(groupNode.entity_id);
      this.markDirty();
      this.render();
      return groupNode;
    }

    ungroupSelectedNodes(explicitGroupNode = null) {
      const targetGroups = new Set();
      if (explicitGroupNode && explicitGroupNode.kind === 'scene_swimlane') {
        targetGroups.add(explicitGroupNode.entity_id);
      } else {
        this.selectedNodeIds.forEach((id) => {
          const n = this.nodes.find((item) => item.entity_id === id);
          if (!n) return;
          if (n.kind === 'scene_swimlane') {
            targetGroups.add(n.entity_id);
          } else {
            this.nodes.forEach((g) => {
              if (g.kind === 'scene_swimlane' && Array.isArray(g.params?.member_ids) && g.params.member_ids.includes(id)) {
                targetGroups.add(g.entity_id);
              }
            });
          }
        });
      }
      if (!targetGroups.size) return false;
      this.nodes = this.nodes.filter((n) => !targetGroups.has(n.entity_id));
      this.connections = this.connections.filter((c) => (
        !targetGroups.has(c.from_node || c.from) && !targetGroups.has(c.to_node || c.to)
      ));
      targetGroups.forEach((id) => this.selectedNodeIds.delete(id));
      if (targetGroups.has(this.selectedNodeId)) {
        this.selectedNodeId = Array.from(this.selectedNodeIds)[0] || null;
      }
      this.markDirty();
      this.render();
      return true;
    }

    recomputeSwimlaneBounds(groupNode) {
      if (!groupNode || groupNode.kind !== 'scene_swimlane') return;
      const memberIds = Array.isArray(groupNode.params?.member_ids) ? groupNode.params.member_ids : [];
      const members = memberIds.map((id) => this.nodes.find((n) => n.entity_id === id)).filter(Boolean);
      if (!members.length) {
        groupNode.bounds = { width: 320, height: 220 };
        return;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      members.forEach((m) => {
        const b = this.getNodeBox(m);
        minX = Math.min(minX, b.x);
        minY = Math.min(minY, b.y);
        maxX = Math.max(maxX, b.x + b.width);
        maxY = Math.max(maxY, b.y + b.height);
      });
      const padX = 24;
      const padTop = 52;
      const padBottom = 24;
      groupNode.position = { x: Math.round(minX - padX), y: Math.round(minY - padTop) };
      groupNode.bounds = {
        width: Math.max(280, Math.round((maxX - minX) + padX * 2)),
        height: Math.max(200, Math.round((maxY - minY) + padTop + padBottom)),
      };
    }

    recomputeAllSwimlaneBounds() {
      this.nodes.forEach((n) => {
        if (n.kind === 'scene_swimlane') this.recomputeSwimlaneBounds(n);
      });
    }

    // ------------------------------------------------------------------
    // CAS 拓扑保存（严格裁剪载荷键 + expected_version 整数）
    // ------------------------------------------------------------------
    markDirty() {
      this.isDirty = true;
      if (!this.saveInFlight) this.setSaveStatus('dirty');
    }

    setSaveStatus(status) {
      this.saveStatus = status;
      if (this.saveStateEl) {
        const labels = {
          clean: '已同步',
          dirty: '未保存',
          saving: '保存中…',
          conflict: '版本冲突 (409)',
          error: '保存失败',
        };
        this.saveStateEl.textContent = labels[status] || status;
        this.saveStateEl.dataset.saveStatus = status;
      }
      if (this.saveBtnEl) {
        this.saveBtnEl.disabled = status === 'saving';
      }
    }

    updateVersionBadge() {
      const verEl = document.getElementById('workspaceCanvasVersion');
      if (verEl && this.currentCanvasMeta?.version) {
        verEl.textContent = `v${this.currentCanvasMeta.version}`;
      }
    }

    buildSavePayload() {
      const expectedVersion = Number.parseInt(this.currentCanvasMeta?.version ?? 1, 10);
      const dedupePorts = global.GWCanvasNodeCards?.dedupePorts;
      const nodesPayload = this.nodes.map((n) => {
        const out = {
          entity_id: String(n.entity_id),
          kind: String(n.kind),
          position: {
            x: Number(n.position?.x) || 0,
            y: Number(n.position?.y) || 0,
          },
          refs: {
            asset_id: n.refs?.asset_id ?? null,
            job_id: n.refs?.job_id ?? null,
          },
          ports: typeof dedupePorts === 'function' ? dedupePorts(n.in_ports, n.out_ports) : [],
          title: n.title || n.entity_id,
          category: n.category || undefined,
          icon_key: n.icon_key || undefined,
          in_ports: Array.isArray(n.in_ports) ? n.in_ports : [],
          out_ports: Array.isArray(n.out_ports) ? n.out_ports : [],
          params: n.params && typeof n.params === 'object' ? n.params : {},
        };
        if (n.condition) out.condition = n.condition;
        if (n.bounds) out.bounds = n.bounds;
        return out;
      });
      const connectionsPayload = this.connections.map((c, idx) => ({
        connection_id: String(c.connection_id || `conn-${idx + 1}`),
        from: String(c.from_node || c.from),
        to: String(c.to_node || c.to),
        from_port: c.from_port || 'out',
        to_port: c.to_port || 'in',
        data_type: c.data_type || 'DEFAULT',
      }));
      return {
        expected_version: expectedVersion,
        viewport: {
          x: Math.round(this.panX),
          y: Math.round(this.panY),
          zoom: Number(this.zoom.toFixed(3)),
        },
        nodes: nodesPayload,
        connections: connectionsPayload,
      };
    }

    async saveTopology() {
      if (!this.currentCanvasId) return { ok: false, error: '未选中画布' };
      if (this.saveInFlight) return { ok: false, error: '正在保存中' };

      const targetCanvasId = this.currentCanvasId;
      const targetLoadSeq = this.canvasLoadSeq;
      const projectId = String(this.currentCanvasMeta?.project_id || '').trim();
      const payload = this.buildSavePayload();

      this.saveInFlight = true;
      this.setSaveStatus('saving');
      this.clearBanner();

      try {
        const endpoint = new URL(`/api/canvases/${encodeURIComponent(targetCanvasId)}`, window.location.origin);
        if (projectId) endpoint.searchParams.set('project_id', projectId);
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(endpoint.toString(), {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (this.currentCanvasId !== targetCanvasId || this.canvasLoadSeq !== targetLoadSeq) {
          return { ok: false, cancelled: true };
        }

        if (res.status === 409) {
          const msg = data?.detail?.message || '检测到画布版本冲突 (409)，已保留当前本地编辑，不会静默覆盖。';
          this.setSaveStatus('conflict');
          this.showBanner('conflict', msg, { actionLabel: '重新加载服务端版本', onAction: () => this.loadAndRenderCanvas(this.currentCanvasId, this.currentCanvasMeta) });
          return { ok: false, status: 409, code: data?.detail?.code || 'CANVAS_VERSION_CONFLICT', message: msg };
        }

        if (!res.ok) {
          const msg = data?.detail?.message || `保存拓扑失败 (HTTP ${res.status})`;
          this.setSaveStatus('error');
          this.showBanner('error', `${msg}（当前画布编辑已保留）`);
          return { ok: false, status: res.status, message: msg };
        }

        const newVersion = Number.parseInt(data?.canvas?.version ?? data?.version ?? (payload.expected_version + 1), 10);
        this.currentCanvasMeta.version = newVersion;
        this.isDirty = false;
        this.setSaveStatus('clean');
        this.updateVersionBadge();
        try {
          window.dispatchEvent(new CustomEvent('gw:canvas-production-updated', { detail: { canvas_id: this.currentCanvasId, source: 'save_topology' } }));
        } catch (_) {}
        return { ok: true, version: newVersion };
      } catch (err) {
        if (this.currentCanvasId !== targetCanvasId || this.canvasLoadSeq !== targetLoadSeq) {
          return { ok: false, cancelled: true };
        }
        const msg = err?.message || '保存拓扑网络异常';
        this.setSaveStatus('error');
        this.showBanner('error', `${msg}（当前画布编辑已保留）`);
        return { ok: false, message: msg };
      } finally {
        this.saveInFlight = false;
        if (this.currentCanvasId === targetCanvasId && this.canvasLoadSeq === targetLoadSeq && this.saveStatus === 'saving') {
          this.setSaveStatus(this.isDirty ? 'dirty' : 'clean');
        }
      }
    }

    // ------------------------------------------------------------------
    // 单节点试跑 / 级联运行（202 Accepted + 持久任务轮询）
    // ------------------------------------------------------------------
    async runNode(node, runMode = 'single') {
      if (!node || !this.currentCanvasId) return null;
      const nodeId = node.entity_id;
      if (this.runningNodeLocks.has(nodeId)) return null;

      this.runningNodeLocks.add(nodeId);
      this.nodeRuntimeStates.set(nodeId, { state: 'submitting' });
      this.renderNodes();

      const targetCanvasId = this.currentCanvasId;
      try {
        // PM 裁决 2.3：dirty 态先自动走 CAS 保存，遇 409 或失败则中止提交
        if (this.isDirty) {
          const saveRes = await this.saveTopology();
          if (!saveRes?.ok) {
            this.nodeRuntimeStates.set(nodeId, {
              state: 'failed',
              error_code: saveRes?.code || 'SAVE_BEFORE_RUN_FAILED',
              error_message: saveRes?.message || '运行前保存拓扑失败，已中止提交',
            });
            this.runningNodeLocks.delete(nodeId);
            this.renderNodes();
            return null;
          }
        }

        if (this.currentCanvasId !== targetCanvasId) {
          this.runningNodeLocks.delete(nodeId);
          return null;
        }

        const projectId = String(this.currentCanvasMeta?.project_id || '').trim();
        const endpoint = new URL(`/api/canvases/${encodeURIComponent(targetCanvasId)}/tasks`, window.location.origin);
        if (projectId) endpoint.searchParams.set('project_id', projectId);

        const body = {
          expected_version: Number.parseInt(this.currentCanvasMeta?.version ?? 1, 10),
          entry_nodes: [nodeId],
          run_mode: runMode === 'cascade' ? 'cascade' : 'single',
          inputs: {},
        };

        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(endpoint.toString(), {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (this.currentCanvasId !== targetCanvasId) {
          this.runningNodeLocks.delete(nodeId);
          return null;
        }

        if (!res.ok) {
          const detail = data?.detail;
          const msg = detail?.message || `触发节点运行失败 (HTTP ${res.status})`;
          this.nodeRuntimeStates.set(nodeId, {
            state: 'failed',
            error_code: detail?.code || `HTTP_${res.status}`,
            error_message: msg,
          });
          this.runningNodeLocks.delete(nodeId);
          this.showBanner('error', msg);
          this.renderNodes();
          return null;
        }

        const jobId = data.job_id;
        this.applyJobPayload(targetCanvasId, data, [nodeId]);
        if (jobId && data.poll_hint && !TERMINAL_JOB_STATES.has(data.state)) {
          this.startJobPolling(targetCanvasId, jobId, data.poll_hint, [nodeId]);
        } else {
          this.runningNodeLocks.delete(nodeId);
        }
        return data;
      } catch (err) {
        if (this.currentCanvasId === targetCanvasId) {
          this.nodeRuntimeStates.set(nodeId, {
            state: 'failed',
            error_code: 'NETWORK_ERROR',
            error_message: err?.message || '任务提交网络异常',
          });
          this.renderNodes();
        }
        this.runningNodeLocks.delete(nodeId);
        return null;
      }
    }

    startJobPolling(canvasId, jobId, pollHint, entryNodeIds) {
      const existing = this.activeJobPolls.get(jobId);
      if (existing?.timerId) clearTimeout(existing.timerId);
      const token = Symbol(jobId);
      const pollEntry = {
        timerId: null,
        canvasId,
        token,
        nodeIds: new Set(entryNodeIds),
        pollSeq: 0,
      };
      this.activeJobPolls.set(jobId, pollEntry);

      const pollOnce = async () => {
        const current = this.activeJobPolls.get(jobId);
        if (!current || current.token !== token || this.currentCanvasId !== canvasId) return;
        const seq = ++current.pollSeq;
        try {
          const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(pollHint || `/api/jobs/${encodeURIComponent(jobId)}`, {
            credentials: 'same-origin',
          });
          const data = await res.json().catch(() => ({}));
          const latest = this.activeJobPolls.get(jobId);
          // 过滤跨画布与乱序回包
          if (!latest || latest.token !== token || this.currentCanvasId !== canvasId || seq < latest.pollSeq) {
            return;
          }
          if (!res.ok) {
            this.activeJobPolls.delete(jobId);
            latest.nodeIds.forEach((nid) => {
              this.runningNodeLocks.delete(nid);
              this.nodeRuntimeStates.set(nid, {
                state: 'failed',
                error_code: `HTTP_${res.status}`,
                error_message: data?.detail?.message || `轮询任务失败 (HTTP ${res.status})`,
              });
            });
            this.renderNodes();
            return;
          }

          const finished = await this.applyJobPayload(canvasId, data, Array.from(latest.nodeIds));
          if (finished || !data.poll_hint) {
            this.activeJobPolls.delete(jobId);
            latest.nodeIds.forEach((nid) => this.runningNodeLocks.delete(nid));
            this.renderNodes();
            try {
              window.dispatchEvent(new CustomEvent('gw:canvas-production-updated', { detail: { canvas_id: canvasId, job_id: jobId, source: 'job_finished' } }));
            } catch (_) {}
            return;
          }
          latest.timerId = setTimeout(pollOnce, this.pollIntervalMs);
        } catch (_) {
          const latest = this.activeJobPolls.get(jobId);
          if (!latest || latest.token !== token || this.currentCanvasId !== canvasId) return;
          latest.timerId = setTimeout(pollOnce, this.pollIntervalMs);
        }
      };

      pollEntry.timerId = setTimeout(pollOnce, this.pollIntervalMs);
    }

    async applyJobPayload(canvasId, data, fallbackNodeIds = []) {
      if (this.currentCanvasId !== canvasId || !data) return true;
      if (data.canvas_id && data.canvas_id !== canvasId) return true;

      const jobState = String(data.state || 'running');
      const nodeStates = data.node_states && typeof data.node_states === 'object' ? data.node_states : null;
      let hasNewAssets = false;

      if (nodeStates && Object.keys(nodeStates).length) {
        Object.entries(nodeStates).forEach(([nid, rec]) => {
          const merged = Object.assign({}, rec, { job_id: data.job_id });
          this.nodeRuntimeStates.set(nid, merged);
          if (Array.isArray(rec?.output_asset_ids) && rec.output_asset_ids.length) {
            hasNewAssets = true;
            const targetNode = this.nodes.find((n) => n.entity_id === nid);
            if (targetNode) {
              targetNode.refs = Object.assign({}, targetNode.refs, {
                asset_id: rec.output_asset_ids[0],
                job_id: data.job_id,
              });
            }
          }
        });
      } else {
        fallbackNodeIds.forEach((nid) => {
          this.nodeRuntimeStates.set(nid, {
            state: jobState,
            job_id: data.job_id,
            output: data.result || null,
            output_asset_ids: data.output_asset_ids || [],
            error_code: data.error_code || null,
            error_message: data.error || null,
          });
          if (Array.isArray(data.output_asset_ids) && data.output_asset_ids.length) {
            hasNewAssets = true;
          }
        });
      }

      if (hasNewAssets && this.currentCanvasMeta?.project_id) {
        await this.loadProjectAssets(this.currentCanvasMeta.project_id);
      }

      this.renderNodes();
      return TERMINAL_JOB_STATES.has(jobState);
    }

    async resumeGateNode(node, decision) {
      const runtime = this.nodeRuntimeStates.get(node.entity_id);
      const jobId = runtime?.job_id;
      if (!jobId) return null;
      try {
        const res = await (typeof window !== 'undefined' && window.GW?.apiFetch ? window.GW.apiFetch : fetch)(`/api/jobs/${encodeURIComponent(jobId)}/resume`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ decision, node_id: node.entity_id }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          this.showBanner('error', data?.detail?.message || `审批恢复失败 (HTTP ${res.status})`);
          return null;
        }
        await this.applyJobPayload(this.currentCanvasId, data, [node.entity_id]);
        if (data.poll_hint && !TERMINAL_JOB_STATES.has(data.state)) {
          this.startJobPolling(this.currentCanvasId, jobId, data.poll_hint, [node.entity_id]);
        }
        return data;
      } catch (err) {
        this.showBanner('error', err?.message || '审批恢复网络异常');
        return null;
      }
    }

    // ------------------------------------------------------------------
    // 顶部提示条（409 冲突 / 错误 / 目录重试）
    // ------------------------------------------------------------------
    showBanner(kind, message, opts = {}) {
      this.statusBanner = { kind, message };
      if (!this.bannerEl) return;
      this.bannerEl.hidden = false;
      this.bannerEl.dataset.bannerKind = kind;
      this.bannerEl.innerHTML = '';
      const textSpan = document.createElement('span');
      textSpan.className = 'gw-canvas-banner-text';
      textSpan.textContent = message;
      this.bannerEl.appendChild(textSpan);
      if (opts.actionLabel && typeof opts.onAction === 'function') {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'gw-canvas-mini-btn is-primary';
        btn.textContent = opts.actionLabel;
        btn.addEventListener('click', () => opts.onAction());
        this.bannerEl.appendChild(btn);
      }
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'gw-canvas-mini-btn';
      closeBtn.textContent = '关闭';
      closeBtn.addEventListener('click', () => this.clearBanner());
      this.bannerEl.appendChild(closeBtn);
    }

    clearBanner() {
      this.statusBanner = null;
      if (this.bannerEl) {
        this.bannerEl.hidden = true;
        this.bannerEl.innerHTML = '';
      }
    }

    // ------------------------------------------------------------------
    // 渲染节点与贝塞尔连线
    // ------------------------------------------------------------------
    renderError(error) {
      if (!this.nodesLayerEl || !this.wiresSvgEl) return;
      this.wiresSvgEl.innerHTML = '';
      const GWDegradation = global.GWDegradation || {};
      const kind = error?.kind || GWDegradation.statusKind?.(error?.status, error?.detail) || 'error';
      const message = error?.message || '画布拓扑加载失败';
      const notice = typeof GWDegradation.noticeHtml === 'function'
        ? GWDegradation.noticeHtml(kind, message)
        : `<div role="status" data-gw-degradation="${kind}">${GWDegradation.escapeHtml?.(message) || message}</div>`;
      this.nodesLayerEl.innerHTML = notice;
      if (global.lucide) global.lucide.createIcons();
    }

    render() {
      if (!this.nodesLayerEl || !this.wiresSvgEl) return;
      this.renderNodes();
      this.renderWires();
    }

    renderNodes() {
      if (!this.nodesLayerEl) return;
      this.nodesLayerEl.innerHTML = '';

      // 泳道渲染在底层，普通节点渲染在上层
      const ordered = [
        ...this.nodes.filter((n) => n.kind === 'scene_swimlane'),
        ...this.nodes.filter((n) => n.kind !== 'scene_swimlane'),
      ];

      ordered.forEach((node) => {
        const runtimeState = this.nodeRuntimeStates.get(node.entity_id) || { state: 'idle' };
        const nodeEl = global.GWCanvasNodeCards?.renderNodeCardElement
          ? global.GWCanvasNodeCards.renderNodeCardElement(node, {
              selected: this.selectedNodeIds.has(node.entity_id),
              runtimeState,
              projectAssets: this.projectAssets,
              inputPortCounts: this.getInputPortCounts(node),
              onParamChange: (targetNode, key, value) => {
                targetNode.params = Object.assign({}, targetNode.params, { [key]: value });
                if (key === 'asset_id') {
                  targetNode.refs = Object.assign({}, targetNode.refs, { asset_id: value || null });
                  this.renderNodes();
                } else if (targetNode.kind === 'camera_radar') {
                  this.renderNodes();
                }
                this.markDirty();
              },
              onRunNode: (targetNode, mode) => this.runNode(targetNode, mode),
              onResumeGate: (targetNode, decision) => this.resumeGateNode(targetNode, decision),
              onUngroup: (targetNode) => this.ungroupSelectedNodes(targetNode),
            })
          : document.createElement('div');

        nodeEl.addEventListener('mouseenter', () => {
          this.hoveredNodeId = node.entity_id;
          if (this.wiringState && this.wiringState.mode === 'shift' && this.wiringState.phase === 'dragging') {
            const rect = nodeEl.getBoundingClientRect();
            this.handleWiringHoverTarget(node, rect.left + 16, rect.top + 24);
          }
        });
        nodeEl.addEventListener('mouseleave', () => {
          if (this.hoveredNodeId === node.entity_id) this.hoveredNodeId = null;
        });

        nodeEl.addEventListener('mousedown', (e) => {
          if (e.button === 1) return; // 中键留给舞台平移
          if (e.button === 0 && this.spaceHeld) return; // Space 抓手平移：放行事件冒泡到舞台
          if (this.gestures?.handleMouseDown?.(e)) return;
          e.stopPropagation();

          // Shift + 长按左键/右键：拖线与多端口放大选择器
          if (e.shiftKey && (e.button === 0 || e.button === 2)) {
            e.preventDefault();
            this.startShiftWiring(node, e);
            return;
          }

          if (e.button !== 0) return;
          if (e.shiftKey) {
            this.toggleNodeSelection(node.entity_id);
          } else if (!this.selectedNodeIds.has(node.entity_id)) {
            this.selectSingleNode(node.entity_id);
          }
          this.startDragNodes(node, e);
        });

        nodeEl.addEventListener('contextmenu', (e) => {
          if (this.gestures?.handleContextMenu?.(e)) return;
          if (e.shiftKey || this.wiringState || e.target?.closest?.('.port-item')) {
            e.preventDefault();
            e.stopPropagation();
          }
        });

        // QIN-780：左键按住端口圆点/端口行直接拖线（阻断节点拖拽与画布框选）
        nodeEl.querySelectorAll('.port-item').forEach((portEl) => {
          portEl.addEventListener('mousedown', (e) => {
            if (e.button === 0 && this.spaceHeld) return; // 放行给舞台抓手平移
            if (e.button !== 0 || e.shiftKey || e.ctrlKey) return;
            e.preventDefault();
            e.stopPropagation();
            this.startPortWiring(node, portEl, e);
          });
        });

        // QIN-780：多图输入端口数量徽标，点击弹出竖列顺序列表
        nodeEl.querySelectorAll('[data-port-order-trigger]').forEach((triggerEl) => {
          triggerEl.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            this.openPortOrderPopover(node, triggerEl.dataset?.portId || '', triggerEl);
          });
        });

        this.nodesLayerEl.appendChild(nodeEl);
      });
    }

    renderWires() {
      if (!this.wiresSvgEl) return;
      const pathsHtml = [];
      const selectedSet = this.selectedNodeIds;
      const highlightedCutIds = this.gestures?.getHighlightedCutConnectionIds?.() || null;
      const selectedConn = this.selectedConnectionId;
      // 多图输入端口：按 this.connections 顺序编号（先接入为 1），删除/调序后自动重算
      const portGroupTotals = new Map();
      this.connections.forEach((conn) => {
        const groupKey = `${conn.to_node || conn.to}::${conn.to_port || ''}`;
        portGroupTotals.set(groupKey, (portGroupTotals.get(groupKey) || 0) + 1);
      });
      const portGroupCursor = new Map();

      this.connections.forEach((conn, idx) => {
        const fromNodeId = conn.from_node || conn.from;
        const toNodeId = conn.to_node || conn.to;
        const fromNode = this.nodes.find((n) => n.entity_id === fromNodeId);
        const toNode = this.nodes.find((n) => n.entity_id === toNodeId);
        if (!fromNode || !toNode) return;

        // 真实端口各自测算，端点直接落在端口圆点中心（含卡片边框内偏移与真实行高）
        const fromPorts = Array.isArray(fromNode.out_ports) ? fromNode.out_ports : [];
        const toPorts = Array.isArray(toNode.in_ports) ? toNode.in_ports : [];
        const outIdx = Math.max(0, fromPorts.findIndex((p) => p.port_id === conn.from_port));
        const inIdx = Math.max(0, toPorts.findIndex((p) => p.port_id === conn.to_port));
        const fromPortId = conn.from_port || fromPorts[outIdx]?.port_id;
        const toPortId = conn.to_port || toPorts[inIdx]?.port_id;
        const fromPt = this.getPortWorldPoint(fromNode, 'out', fromPortId);
        const toPt = this.getPortWorldPoint(toNode, 'in', toPortId);
        const x1 = fromPt.x;
        const y1 = fromPt.y;
        const x2 = toPt.x;
        const y2 = toPt.y;

        const dx = Math.max(55, Math.abs(x2 - x1) * 0.45);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        const dType = String(conn.data_type || 'DEFAULT').toUpperCase();
        const cutKey = String(conn.connection_id || `__idx_${idx}`);
        const isSlashCutTarget = Boolean(highlightedCutIds && highlightedCutIds.has(cutKey));
        const dotColor = isSlashCutTarget ? '#dfc384' : (PORT_COLORS[dType] || PORT_COLORS.DEFAULT);
        const connKey = this.connectionKey(conn);
        const isConnSelected = Boolean(selectedConn) && connKey === selectedConn;

        const isConnectedToSelected = selectedSet.size > 0 && (selectedSet.has(fromNodeId) || selectedSet.has(toNodeId));
        // QIN-780 高亮修正：默认未选中连线保持明显透明度；选中连线不透明加粗并带流光，其余进一步弱化
        let baseOpacity = selectedSet.size ? (isConnectedToSelected ? '0.95' : '0.16') : '0.38';
        let strokeWidth = isConnectedToSelected ? 2.4 : 1.8;
        if (selectedConn) {
          baseOpacity = isConnSelected ? '1' : '0.14';
          strokeWidth = isConnSelected ? 3.2 : 1.4;
        }
        if (isSlashCutTarget) {
          baseOpacity = '1';
          strokeWidth = 3.2;
        }

        let flowSpindleHtml = '';
        if (isConnectedToSelected || isConnSelected) {
          const maxLen = 44;
          flowSpindleHtml = SPINDLE_STEPS.map((st) => {
            const shift = (maxLen - st.len) / 2;
            return `<path class="canvas-topology-wire-flow" d="${d}" pathLength="100" stroke="${dotColor}" stroke-width="${st.width + 0.5}" stroke-opacity="${st.opacity * 1.5}" stroke-dasharray="${st.len} 200" style="--taper-shift: ${shift}px;" />`;
          }).join('');
        }

        const midX = Math.round(((x1 + x2) / 2) * 10) / 10;
        const midY = Math.round(((y1 + y2) / 2) * 10) / 10;
        const portGroupKey = `${toNodeId}::${conn.to_port || ''}`;
        const groupTotal = portGroupTotals.get(portGroupKey) || 0;
        let orderHtml = '';
        if (groupTotal > 1) {
          const orderNumber = (portGroupCursor.get(portGroupKey) || 0) + 1;
          portGroupCursor.set(portGroupKey, orderNumber);
          const t = 0.36;
          const mt = 1 - t;
          const bx = (mt ** 3) * x1 + 3 * (mt ** 2) * t * (x1 + dx) + 3 * mt * (t ** 2) * (x2 - dx) + (t ** 3) * x2;
          const by = (mt ** 3) * y1 + 3 * (mt ** 2) * t * y1 + 3 * mt * (t ** 2) * y2 + (t ** 3) * y2;
          const badgeOpacity = (isConnectedToSelected || isConnSelected) ? '1' : '0.86';
          orderHtml = `<g class="gw-canvas-wire-order" data-wire-order="${orderNumber}" transform="translate(${Math.round(bx * 10) / 10}, ${Math.round(by * 10) / 10})" opacity="${badgeOpacity}" pointer-events="none">
              <circle class="gw-canvas-wire-order-halo" r="8.5" />
              <text class="gw-canvas-wire-order-text" text-anchor="middle" dominant-baseline="central">${orderNumber}</text>
            </g>`;
        }
        const deleteHtml = isConnSelected
          ? `<g class="gw-canvas-wire-delete" data-wire-delete-id="${escapeHtml(connKey)}" transform="translate(${midX}, ${midY})" role="button" aria-label="删除连线" pointer-events="all">
              <circle class="gw-canvas-wire-delete-halo" r="12" />
              <path class="gw-canvas-wire-delete-x" d="M -4 -4 L 4 4 M 4 -4 L -4 4" />
            </g>`
          : '';

        const groupClasses = `wire-group${isConnectedToSelected ? ' is-highlighted' : ''}${isConnSelected ? ' is-selected' : ''}${isSlashCutTarget ? ' is-slash-cut-target' : ''}`;
        pathsHtml.push(`
          <g class="${groupClasses}" data-wire-from="${escapeHtml(fromNodeId)}" data-wire-to="${escapeHtml(toNodeId)}" data-connection-id="${escapeHtml(connKey)}"${isSlashCutTarget ? ' data-gesture-hit="cut"' : ''}>
            <path class="canvas-topology-wire-hit" d="${d}" fill="none" stroke="transparent" stroke-width="14" pointer-events="stroke" />
            <path class="canvas-topology-wire-base" d="${d}" stroke="${dotColor}" stroke-width="${strokeWidth}" stroke-opacity="${baseOpacity}" />
            ${flowSpindleHtml}
            <circle class="canvas-topology-wire-cap" cx="${x1}" cy="${y1}" r="3" fill="${dotColor}" opacity="${baseOpacity}" />
            <circle class="canvas-topology-wire-cap" cx="${x2}" cy="${y2}" r="3" fill="${dotColor}" opacity="${baseOpacity}" />
            ${orderHtml}
            ${deleteHtml}
          </g>
        `);
      });

      // 临时拖线预览虚线（Shift 整卡拖线 / 端口圆点直拖共用；命中兼容端口时吸附）
      if (this.wiringState) {
        const ws = this.wiringState;
        const isPortMode = ws.mode === 'port';
        let targetPt = ws.pointerWorld || { x: 0, y: 0 };
        if (isPortMode && ws.hoverPort?.compatible) {
          const hoverNode = this.nodes.find((n) => n.entity_id === ws.hoverPort.nodeId);
          if (hoverNode) targetPt = this.getPortWorldPoint(hoverNode, ws.hoverPort.direction, ws.hoverPort.portId);
        } else if (!isPortMode && ws.targetNode && ws.targetPort) {
          targetPt = this.getPortWorldPoint(ws.targetNode, 'in', ws.targetPort.port_id);
        }
        const previewSources = isPortMode
          ? [{ node: ws.sourceNode, port: ws.sourcePort, direction: ws.sourceDirection }]
          : (Array.isArray(ws.sources) && ws.sources.length
            ? ws.sources
            : [{ node: ws.sourceNode, port: ws.sourcePort, direction: 'out' }]);
        previewSources.forEach((entry) => {
          const srcNode = entry?.node;
          const srcPort = entry?.port;
          if (!srcNode || !srcPort) return;
          const sourcePt = this.getPortWorldPoint(srcNode, entry.direction || 'out', srcPort.port_id);
          const fromIn = isPortMode && ws.sourceDirection === 'in';
          const px1 = fromIn ? targetPt.x : sourcePt.x;
          const py1 = fromIn ? targetPt.y : sourcePt.y;
          const px2 = fromIn ? sourcePt.x : targetPt.x;
          const py2 = fromIn ? sourcePt.y : targetPt.y;
          const pdx = Math.max(45, Math.abs(px2 - px1) * 0.45);
          const pd = `M ${px1} ${py1} C ${px1 + pdx} ${py1}, ${px2 - pdx} ${py2}, ${px2} ${py2}`;
          const color = PORT_COLORS[String(srcPort.data_type || ws.sourcePort?.data_type || 'ANY').toUpperCase()] || PORT_COLORS.ANY;
          pathsHtml.push(`<path class="gw-canvas-wire-preview" d="${pd}" stroke="${color}" stroke-width="2.2" stroke-dasharray="6 4" fill="none" />`);
        });
      }

      this.wiresSvgEl.innerHTML = pathsHtml.join('');
    }

    // ------------------------------------------------------------------
    // 选择与鼠标/键盘手势
    // ------------------------------------------------------------------
    selectNode(nodeId) {
      if (!nodeId) {
        this.selectedNodeId = null;
        this.selectedNodeIds.clear();
        this.selectedConnectionId = null;
      } else {
        this.selectSingleNode(nodeId);
        return;
      }
      this.syncSelectionDom();
    }

    selectSingleNode(nodeId) {
      this.selectedNodeIds.clear();
      if (nodeId) this.selectedNodeIds.add(nodeId);
      this.selectedNodeId = nodeId || null;
      this.selectedConnectionId = null;
      this.syncSelectionDom();
    }

    toggleNodeSelection(nodeId) {
      if (this.selectedNodeIds.has(nodeId)) {
        this.selectedNodeIds.delete(nodeId);
      } else {
        this.selectedNodeIds.add(nodeId);
      }
      this.selectedNodeId = Array.from(this.selectedNodeIds)[this.selectedNodeIds.size - 1] || null;
      this.selectedConnectionId = null;
      this.syncSelectionDom();
    }

    syncSelectionDom() {
      this.syncNodeSelectionClasses();
      this.renderWires();
    }

    onStageMouseDown(e) {
      if (!this.isCanvasActive()) return;
      // 鼠标中键长按 或 按住 Space 左键：抓手平移画布
      if (e.button === 1 || (e.button === 0 && this.spaceHeld)) {
        e.preventDefault();
        this.isPanning = true;
        this.spacePanActive = this.spaceHeld && e.button === 0;
        this.suppressWireClick = false;
        this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
        this.stageEl.classList.add('is-panning');
        return;
      }
      if (this.gestures?.handleMouseDown?.(e)) return;

      // 空白区域左键：开始框选
      if (e.button === 0 && (e.target === this.stageEl || e.target === this.viewportEl || e.target === this.wiresSvgEl || e.target === this.nodesLayerEl)) {
        if (!e.shiftKey) {
          this.selectNode(null);
        }
        this.isMarquee = true;
        const rect = this.stageEl.getBoundingClientRect();
        this.marqueeStart = { x: e.clientX - rect.left, y: e.clientY - rect.top };
        if (this.marqueeEl) {
          this.marqueeEl.hidden = false;
          this.marqueeEl.style.left = `${this.marqueeStart.x}px`;
          this.marqueeEl.style.top = `${this.marqueeStart.y}px`;
          this.marqueeEl.style.width = '0px';
          this.marqueeEl.style.height = '0px';
        }
      }
    }

    onStageContextMenu(e) {
      if (!this.isCanvasActive()) return;
      if (this.gestures?.handleContextMenu?.(e)) return;
      if (this.spaceHeld || e.shiftKey || this.wiringState) {
        e.preventDefault();
        return;
      }
      // 画布空白处右键：弹出节点创建宽弹窗
      if (!e.target?.closest?.('.canvas-workspace-node')) {
        e.preventDefault();
        const worldPos = this.clientToWorld(e.clientX, e.clientY);
        this.openNodeMenu({ worldPos, triggerEl: this.stageEl });
      }
    }

    onStageWheel(e) {
      if (!this.isCanvasActive()) return;
      if (e.target?.closest?.('textarea, select, .gw-canvas-node-menu-panel')) return;
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.9;
      this.zoomAt(e.clientX, e.clientY, factor);
    }

    startDragNodes(primaryNode, e) {
      this.isDraggingNode = true;
      this.activeDragNode = primaryNode;
      this.dragStartClient = { x: e.clientX, y: e.clientY };
      this.dragOrigins.clear();

      const moveSet = new Set(this.selectedNodeIds);
      moveSet.add(primaryNode.entity_id);
      // 若拖动泳道，一并携带成员节点
      Array.from(moveSet).forEach((id) => {
        const n = this.nodes.find((item) => item.entity_id === id);
        if (n?.kind === 'scene_swimlane' && Array.isArray(n.params?.member_ids)) {
          n.params.member_ids.forEach((mid) => moveSet.add(mid));
        }
      });

      moveSet.forEach((id) => {
        const n = this.nodes.find((item) => item.entity_id === id);
        if (n) {
          this.dragOrigins.set(id, { x: n.position?.x || 0, y: n.position?.y || 0 });
        }
      });
    }

    onMouseMove(e) {
      if (this.gestures?.handleMouseMove?.(e)) return;
      if (this.isPanning) {
        this.panX = this.panStart.panX + (e.clientX - this.panStart.x);
        this.panY = this.panStart.panY + (e.clientY - this.panStart.y);
        this.applyViewportTransform();
        return;
      }

      if (this.wiringState) {
        this.wiringState.pointerWorld = this.clientToWorld(e.clientX, e.clientY);
        if (this.wiringState.mode === 'port') this.updatePortWiringHover(e);
        this.renderWires();
        return;
      }

      if (this.isMarquee && this.stageEl) {
        const rect = this.stageEl.getBoundingClientRect();
        const curX = e.clientX - rect.left;
        const curY = e.clientY - rect.top;
        const left = Math.min(this.marqueeStart.x, curX);
        const top = Math.min(this.marqueeStart.y, curY);
        const width = Math.abs(curX - this.marqueeStart.x);
        const height = Math.abs(curY - this.marqueeStart.y);
        if (this.marqueeEl) {
          this.marqueeEl.style.left = `${left}px`;
          this.marqueeEl.style.top = `${top}px`;
          this.marqueeEl.style.width = `${width}px`;
          this.marqueeEl.style.height = `${height}px`;
        }
        // 换算到世界坐标进行框选命中判定
        const wx1 = (left - this.panX) / this.zoom;
        const wy1 = (top - this.panY) / this.zoom;
        const wx2 = (left + width - this.panX) / this.zoom;
        const wy2 = (top + height - this.panY) / this.zoom;
        this.selectedNodeIds.clear();
        this.nodes.forEach((n) => {
          if (n.kind === 'scene_swimlane') return;
          const b = this.getNodeBox(n);
          const intersects = b.x < wx2 && (b.x + b.width) > wx1 && b.y < wy2 && (b.y + b.height) > wy1;
          if (intersects) this.selectedNodeIds.add(n.entity_id);
        });
        this.selectedNodeId = Array.from(this.selectedNodeIds)[0] || null;
        this.syncSelectionDom();
        return;
      }

      if (!this.isDraggingNode || !this.activeDragNode) return;
      const dx = (e.clientX - this.dragStartClient.x) / this.zoom;
      const dy = (e.clientY - this.dragStartClient.y) / this.zoom;

      this.dragOrigins.forEach((origin, id) => {
        const node = this.nodes.find((n) => n.entity_id === id);
        if (!node) return;
        const newX = Math.round(origin.x + dx);
        const newY = Math.round(origin.y + dy);
        node.position = { x: newX, y: newY };
        const el = this.nodesLayerEl?.querySelector?.(`[data-node-id="${escapeSelector(id)}"]`);
        if (el) {
          el.style.left = `${newX}px`;
          el.style.top = `${newY}px`;
        }
      });
      this.gestures?.handleNodeDragMove?.(this.activeDragNode, this.dragOrigins, e.clientX, e.clientY);
      this.renderWires();
    }

    onMouseUp(e) {
      if (this.gestures?.handleMouseUp?.(e)) return;
      if (this.isPanning) {
        const moved = Math.abs(this.panX - this.panStart.panX) > 2 || Math.abs(this.panY - this.panStart.panY) > 2;
        this.isPanning = false;
        this.spacePanActive = false;
        this.stageEl?.classList.remove('is-panning');
        if (this.spaceHeld) this.stageEl?.classList.add('is-space-pan');
        if (moved) {
          this.suppressWireClick = true;
          setTimeout(() => { this.suppressWireClick = false; }, 0);
        }
      }

      if (this.isMarquee) {
        this.isMarquee = false;
        if (this.marqueeEl) this.marqueeEl.hidden = true;
      }

      if (this.wiringState) {
        // QIN-780：端口圆点直拖落线（命中具体端口优先，落在卡片空白处按兼容端口兜底）
        if (this.wiringState.mode === 'port') {
          const info = this.resolveDropCandidate(e);
          this.finishPortWiring(info?.node || null, info?.port || null, info?.direction || null);
          return;
        }
        // 若正在展示多端口放大器，等待用户点击/松手在放大器按钮上；否则直接按悬停目标落线
        if (!this.portPickerEl) {
          const targetEl = e?.target?.closest?.('.canvas-workspace-node');
          const targetId = targetEl?.dataset?.nodeId || this.hoveredNodeId;
          const targetNode = targetId ? this.nodes.find((n) => n.entity_id === targetId) : null;
          this.finishShiftWiring(targetNode, null);
        }
        return;
      }

      if (this.isDraggingNode) {
        const primaryDragNode = this.activeDragNode;
        const movedIds = Array.from(this.dragOrigins.keys());
        this.isDraggingNode = false;
        this.activeDragNode = null;
        this.dragOrigins.clear();

        if (this.gestures?.handleNodeDragEnd?.(primaryDragNode)) {
          return;
        }

        // 拖动落位执行防遮挡自动推开
        const excludeSet = new Set(movedIds);
        movedIds.forEach((id) => {
          const node = this.nodes.find((n) => n.entity_id === id);
          if (!node || node.kind === 'scene_swimlane') return;
          excludeSet.delete(id);
          node.position = this.resolveNonOverlappingPosition(node, node.position, excludeSet);
        });
        this.recomputeAllSwimlaneBounds();
        this.markDirty();
        this.render();
      }
    }

    onKeyDown(e) {
      if (!this.isCanvasActive()) return;
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (this.gestures?.handleKeyDown?.(e)) return;
      if (global.GWCanvasNodeMenu?.isOpen?.()) return;
      if (global.GWSpaceHotbox?.getState?.() === 'open') return;

      // Space 按住作为抓手：聚焦在输入框/按钮等交互控件内时不抢键（热盒处于 pressing 仲裁态时不抢占）
      const isSpaceKey = e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';
      if (isSpaceKey) {
        if (global.GWSpaceHotbox?.getState?.() === 'pressing') return;
        if (isInteractiveControlElement(document.activeElement)) return;
        e.preventDefault();
        if (!this.spaceHeld) {
          this.spaceHeld = true;
          this.stageEl?.classList.add('is-space-pan');
        }
        return;
      }
      if (isTextInputElement(document.activeElement)) return;

      // Esc：取消端口/Shift 拖线、取消连线选中、关闭顺序弹层或收起操作提示
      if (e.key === 'Escape') {
        if (this.wiringState) {
          e.preventDefault();
          this.cancelWiring();
          return;
        }
        if (this.portOrderPopoverEl) {
          e.preventDefault();
          this.closePortOrderPopover();
          return;
        }
        if (this.selectedConnectionId) {
          e.preventDefault();
          this.selectedConnectionId = null;
          this.renderWires();
          return;
        }
        if (this.helpPanelEl && !this.helpPanelEl.hidden) {
          e.preventDefault();
          this.toggleHelpPanel(false);
          return;
        }
        return;
      }

      // F：聚焦并放大选中卡片
      if (!e.ctrlKey && !e.metaKey && !e.altKey && String(e.key).toLowerCase() === 'f') {
        e.preventDefault();
        this.focusSelectedNode();
        return;
      }

      // Tab 键打开节点创建宽弹窗
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        this.openNodeMenu({ triggerEl: document.activeElement });
        return;
      }

      // Ctrl/Cmd + S 保存拓扑
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && String(e.key).toLowerCase() === 's') {
        e.preventDefault();
        this.saveTopology();
        return;
      }

      // Ctrl/Cmd + G 打组（scene_swimlane）
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && String(e.key).toLowerCase() === 'g') {
        e.preventDefault();
        this.groupSelectedNodes();
        return;
      }

      // Shift + G 解组
      if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && String(e.key).toLowerCase() === 'g') {
        e.preventDefault();
        this.ungroupSelectedNodes();
        return;
      }

      // Delete / Backspace 删除选中的连线（优先）或选中节点及关联连线
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selectedConnectionId) {
          e.preventDefault();
          this.deleteConnectionByKey(this.selectedConnectionId);
        } else if (this.selectedNodeIds.size > 0) {
          e.preventDefault();
          this.deleteSelectedNodes();
        }
      }
    }

    onKeyUp(e) {
      const isSpaceKey = e.code === 'Space' || e.key === ' ' || e.key === 'Spacebar';
      if (!isSpaceKey) return;
      if (this.spaceHeld) this.resetSpacePan();
    }

    onWindowBlur() {
      this.resetSpacePan();
      if (this.isPanning) {
        this.isPanning = false;
        this.spacePanActive = false;
        this.stageEl?.classList.remove('is-panning');
      }
    }

    resetSpacePan() {
      this.spaceHeld = false;
      this.spacePanActive = false;
      this.stageEl?.classList.remove('is-space-pan');
    }

    focusSelectedNode() {
      const nodeId = this.selectedNodeId || Array.from(this.selectedNodeIds)[0] || null;
      if (!nodeId) return false;
      const node = this.nodes.find((n) => n.entity_id === nodeId);
      if (!node) return false;
      const box = this.getNodeBox(node);
      const stageRect = this.stageEl?.getBoundingClientRect?.() || {};
      const stageW = Number(stageRect.width) || Number(this.stageEl?.clientWidth) || 0;
      const stageH = Number(stageRect.height) || Number(this.stageEl?.clientHeight) || 0;
      const targetZoom = Math.min(MAX_ZOOM, Math.max(1.5, this.zoom));
      this.zoom = targetZoom;
      const centerX = box.x + box.width / 2;
      const centerY = box.y + box.height / 2;
      this.panX = Math.round(stageW / 2 - centerX * targetZoom);
      this.panY = Math.round(stageH / 2 - centerY * targetZoom);
      this.applyViewportTransform();
      return true;
    }

    async exportCurrentCanvas() {
      if (!this.currentCanvasId) return;
      try {
        const payload = {
          canvas_id: this.currentCanvasId,
          version: this.currentCanvasMeta?.version || 1,
          nodes: this.nodes,
          connections: this.connections,
          exported_at: new Date().toISOString(),
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${this.currentCanvasId}-topology.godmap`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      } catch (err) {
        console.error('导出失败:', err);
      }
    }
  }

  // 挂载全局单例
  global.CanvasWorkspaceEngine = new CanvasWorkspaceEngine();

  // QIN-765 / QIN-768：向全站统一上下文总线注册画布场景读取器
  (function registerWorkbenchContextProvider() {
    const engine = global.CanvasWorkspaceEngine;
    const readCanvasContext = () => {
      const params = new URLSearchParams(global.location?.search || '');
      const selectedList = engine?.selectedNodeIds?.size
        ? Array.from(engine.selectedNodeIds).map(String)
        : (engine?.selectedNodeId ? [String(engine.selectedNodeId)] : []);
      const activeTasks = engine?.activeJobPolls?.size ? Array.from(engine.activeJobPolls.keys()).map(String) : [];
      return {
        page: '画布/分镜',
        projectId: engine?.currentCanvasMeta?.project_id
          || engine?.currentCanvasMeta?.project
          || params.get('project_id')
          || params.get('project')
          || null,
        episodeId: engine?.currentCanvasMeta?.episode_id || params.get('episode_id') || params.get('episode') || null,
        stage: 'canvas',
        selectedAssetIds: [],
        selectedNodeIds: selectedList,
        activeTaskIds: activeTasks,
        filters: engine?.currentCanvasId ? { canvasId: String(engine.currentCanvasId) } : {},
      };
    };
    const entry = ['storyboard', readCanvasContext, { view: 'canvas' }];
    if (global.GWContextProvider?.register) global.GWContextProvider.register(...entry);
    else (((global.GW = global.GW || {}).internal = global.GW.internal || {}).__gwContextProviderQueue = global.GW.internal.__gwContextProviderQueue || []).push(entry);
  })();

  // QIN-769：向 Space Hotbox 注册画布选中卡片多动作闭环（独立代码块，降低并发冲突）
  (function registerCanvasSpaceHotbox() {
    const engine = global.CanvasWorkspaceEngine;
    const getSelectedNodes = () => {
      if (!engine || !Array.isArray(engine.nodes)) return [];
      const ids = engine.selectedNodeIds?.size
        ? Array.from(engine.selectedNodeIds)
        : (engine.selectedNodeId ? [engine.selectedNodeId] : []);
      const idSet = new Set(ids.map(String));
      return engine.nodes.filter((n) => idSet.has(String(n.entity_id)));
    };
    const findFirstOutputAsset = (nodes) => {
      for (const n of nodes) {
        if (n?.refs?.asset_id) return String(n.refs.asset_id);
        const rec = engine?.nodeRuntimeStates?.get?.(n.entity_id);
        if (Array.isArray(rec?.output_asset_ids) && rec.output_asset_ids.length) {
          return String(rec.output_asset_ids[0]);
        }
      }
      return null;
    };
    const duplicateSelectedNodes = () => {
      const selected = getSelectedNodes().filter((n) => n.kind !== 'scene_swimlane');
      if (!selected.length) return [];
      const created = [];
      for (const src of selected) {
        const clone = JSON.parse(JSON.stringify(src));
        const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        clone.entity_id = `node_${suffix}`;
        clone.title = `${src.title || src.kind || '节点'} (副本)`;
        clone.position = {
          x: Math.round((Number(src.position?.x) || 120) + 40),
          y: Math.round((Number(src.position?.y) || 120) + 40),
        };
        clone.refs = { asset_id: null, job_id: null };
        engine.nodes.push(clone);
        created.push(clone);
      }
      if (created.length) {
        engine.selectedNodeIds.clear();
        created.forEach((n) => engine.selectedNodeIds.add(n.entity_id));
        engine.selectedNodeId = created[0].entity_id;
        engine.renderAllNodes?.();
        engine.renderAllWires?.();
        engine.markDirty?.();
      }
      return created;
    };

    const provider = {
      isApplicable(snapshot) {
        if (typeof engine?.isCanvasActive === 'function' && !engine.isCanvasActive()) {
          if (!(Array.isArray(snapshot?.selectedNodeIds) && snapshot.selectedNodeIds.length > 0)) {
            return false;
          }
        }
        return getSelectedNodes().length > 0;
      },
      describeAction(actionId) {
        const selected = getSelectedNodes();
        const hasGroup = selected.some((n) => n.kind === 'scene_swimlane');
        const runnable = selected.some((n) => n.kind !== 'scene_swimlane');
        if (actionId === 'run_node') {
          return { disabled: !runnable };
        }
        if (actionId === 'duplicate_node') {
          return { disabled: !runnable };
        }
        if (actionId === 'toggle_group') {
          const nonGroupCount = selected.filter((n) => n.kind !== 'scene_swimlane').length;
          return {
            label: hasGroup ? '解组选中泳道' : '打组选中卡片',
            disabled: !hasGroup && nonGroupCount < 2,
          };
        }
        if (actionId === 'view_output') {
          const assetId = findFirstOutputAsset(selected);
          return { disabled: !assetId, badge: assetId ? '有输出' : '暂无' };
        }
        if (actionId === 'delete_node') {
          return { danger: true, disabled: selected.length === 0 };
        }
        return {};
      },
      execute(actionId, snapshot) {
        const selected = getSelectedNodes();
        if (!selected.length) return false;
        if (actionId === 'run_node') {
          const targets = selected.filter((n) => n.kind !== 'scene_swimlane');
          targets.forEach((node) => engine.runNode?.(node, 'single'));
          return targets.length > 0;
        }
        if (actionId === 'duplicate_node') {
          return duplicateSelectedNodes().length > 0;
        }
        if (actionId === 'toggle_group') {
          const hasGroup = selected.some((n) => n.kind === 'scene_swimlane');
          if (hasGroup) {
            const ok = Boolean(engine.ungroupSelectedNodes?.());
            if (!ok) engine.showBanner?.('info', '未找到可解组的场次泳道。');
            return ok;
          }
          const groupNode = engine.groupSelectedNodes?.();
          if (!groupNode) {
            engine.showBanner?.('info', '请至少选中 2 张非泳道卡片后再打组。');
            return false;
          }
          return true;
        }
        if (actionId === 'view_output') {
          const assetId = findFirstOutputAsset(selected);
          if (!assetId) return false;
          const openTargetAsset = () => {
            if (typeof global.GWAssetManager?.openAsset === 'function') {
              global.GWAssetManager.openAsset(assetId);
              return true;
            }
            const targetUrl = `/static/pages/assets.html?highlight=${encodeURIComponent(assetId)}`;
            if (!global.GW?.internal?.testDisableWindowOpen && global.location) {
              global.location.href = targetUrl;
            }
            return true;
          };
          if (engine?.isDirty && typeof engine.saveTopology === 'function') {
            return Promise.resolve(engine.saveTopology()).then((res) => {
              if (!res?.ok) {
                engine.showBanner?.('error', res?.message || '画布存在未保存编辑且保存失败，已取消跳转资产库。');
                return false;
              }
              return openTargetAsset();
            });
          }
          return openTargetAsset();
        }
        if (actionId === 'send_to_agent') {
          if (global.GlobalAgentDrawer?.open) {
            global.GlobalAgentDrawer.open({ source: 'space-hotbox', context: snapshot });
            return true;
          }
          if (global.GlobalAgentDrawer?.toggle) {
            global.GlobalAgentDrawer.toggle({ source: 'space-hotbox', context: snapshot });
            return true;
          }
          return false;
        }
        if (actionId === 'delete_node') {
          engine.deleteSelectedNodes?.();
          return true;
        }
        return false;
      },
    };

    const entry = ['canvas', provider];
    if (global.GWSpaceHotbox?.registerScene) global.GWSpaceHotbox.registerScene(...entry);
    else (((global.GW = global.GW || {}).internal = global.GW.internal || {}).spaceHotboxQueue = global.GW.internal.spaceHotboxQueue || []).push(entry);
  })();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => global.CanvasWorkspaceEngine.init());
  } else {
    global.CanvasWorkspaceEngine.init();
  }
})(window);
