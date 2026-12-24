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
  const DEFAULT_NODE_HEIGHT = 176;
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
      this.panStart = { x: 0, y: 0, panX: 0, panY: 0 };
      this.isMarquee = false;
      this.marqueeStart = { x: 0, y: 0 };

      // Shift+左/右键多端口放大连线状态
      this.wiringState = null;
      this.portPickerEl = null;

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
          this.loadAndRenderCanvas(e.detail.id, e.detail);
        }
      });

      this.applyViewportTransform();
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
    }

    async ensureCatalogLoaded(force = false) {
      if (!force && this.catalog && Array.isArray(this.catalog.nodes) && this.catalog.nodes.length) {
        return this.catalog;
      }
      if (!force && this.catalogPromise) return this.catalogPromise;

      this.catalogError = null;
      this.catalogPromise = (async () => {
        try {
          const res = await fetch('/api/canvases/node-catalog', { credentials: 'same-origin' });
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
        const res = await fetch(url.toString(), { credentials: 'same-origin' });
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
        const res = await fetch(endpoint.toString(), {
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
        if (!Array.isArray(node.in_ports)) {
          node.in_ports = (spec.inputs || []).map((p) => ({
            port_id: p.port_id,
            name: p.label || p.port_id,
            data_type: p.data_type || 'TEXT',
            required: Boolean(p.required),
          }));
        }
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
      let x = Math.max(16, Math.round(box.x));
      let y = Math.max(16, Math.round(box.y));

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
            } else if (minPush === pushLeft && obs.x - box.width - gap >= 16) {
              x = Math.round(obs.x - box.width - gap);
            } else if (minPush === pushUp && obs.y - box.height - gap >= 16) {
              y = Math.round(obs.y - box.height - gap);
            } else {
              x = Math.round(obs.x + obs.width + gap);
            }
            break;
          }
        }
        if (!collided) break;
      }

      return { x: Math.max(16, x), y: Math.max(16, y) };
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
      return conn;
    }

    // ------------------------------------------------------------------
    // Shift + 长按左/右键连线与多端口放大选择器
    // ------------------------------------------------------------------
    startShiftWiring(sourceNode, e) {
      const outPorts = Array.isArray(sourceNode.out_ports) ? sourceNode.out_ports : [];
      if (!outPorts.length) return;
      const targetSlot = e.button === 2 ? 1 : 0; // 左键→第1输入口，右键→第2输入口
      const worldPt = this.clientToWorld(e.clientX, e.clientY);

      this.wiringState = {
        sourceNode,
        sourcePort: outPorts[0],
        targetSlot,
        targetNode: null,
        pointerWorld: worldPt,
        phase: outPorts.length > 1 ? 'pick_out' : 'dragging',
      };

      if (outPorts.length > 1) {
        this.showPortPicker('out', sourceNode, outPorts, 0, e.clientX, e.clientY, (pickedPort) => {
          if (!this.wiringState) return;
          this.wiringState.sourcePort = pickedPort;
          this.wiringState.phase = 'dragging';
          this.closePortPicker();
          this.renderWires();
        });
      }
      this.renderWires();
    }

    handleWiringHoverTarget(targetNode, clientX, clientY) {
      if (!this.wiringState || !targetNode) return;
      if (targetNode.entity_id === this.wiringState.sourceNode.entity_id) return;
      if (targetNode.kind === 'scene_swimlane') return;
      if (this.wiringState.targetNode?.entity_id === targetNode.entity_id) return;

      this.wiringState.targetNode = targetNode;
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
      const { sourceNode, sourcePort, targetSlot } = this.wiringState;
      if (targetNode && targetNode.entity_id !== sourceNode.entity_id) {
        const inPorts = Array.isArray(targetNode.in_ports) ? targetNode.in_ports : [];
        const pickedIn = explicitInPort || inPorts[Math.min(inPorts.length - 1, targetSlot)] || inPorts[0];
        if (pickedIn) {
          this.addConnection(
            sourceNode.entity_id,
            sourcePort.port_id,
            targetNode.entity_id,
            pickedIn.port_id,
            sourcePort.data_type || pickedIn.data_type
          );
        }
      }
      this.wiringState = null;
      this.closePortPicker();
      this.renderWires();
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
      groupNode.position = { x: Math.max(8, Math.round(minX - padX)), y: Math.max(8, Math.round(minY - padTop)) };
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
      const projectId = String(this.currentCanvasMeta?.project_id || '').trim();
      const payload = this.buildSavePayload();

      this.saveInFlight = true;
      this.setSaveStatus('saving');
      this.clearBanner();

      try {
        const endpoint = new URL(`/api/canvases/${encodeURIComponent(targetCanvasId)}`, window.location.origin);
        if (projectId) endpoint.searchParams.set('project_id', projectId);
        const res = await fetch(endpoint.toString(), {
          method: 'PATCH',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (this.currentCanvasId !== targetCanvasId) {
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
        return { ok: true, version: newVersion };
      } catch (err) {
        if (this.currentCanvasId !== targetCanvasId) return { ok: false, cancelled: true };
        const msg = err?.message || '保存拓扑网络异常';
        this.setSaveStatus('error');
        this.showBanner('error', `${msg}（当前画布编辑已保留）`);
        return { ok: false, message: msg };
      } finally {
        this.saveInFlight = false;
        if (this.saveStatus === 'saving') {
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

        const res = await fetch(endpoint.toString(), {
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
          const res = await fetch(pollHint || `/api/jobs/${encodeURIComponent(jobId)}`, {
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
        const res = await fetch(`/api/jobs/${encodeURIComponent(jobId)}/resume`, {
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
          if (this.wiringState && this.wiringState.phase === 'dragging') {
            const rect = nodeEl.getBoundingClientRect();
            this.handleWiringHoverTarget(node, rect.left + 16, rect.top + 24);
          }
        });
        nodeEl.addEventListener('mouseleave', () => {
          if (this.hoveredNodeId === node.entity_id) this.hoveredNodeId = null;
        });

        nodeEl.addEventListener('mousedown', (e) => {
          if (e.button === 1) return; // 中键留给舞台平移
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
          if (e.shiftKey || this.wiringState) {
            e.preventDefault();
            e.stopPropagation();
          }
        });

        this.nodesLayerEl.appendChild(nodeEl);
      });
    }

    renderWires() {
      if (!this.wiresSvgEl) return;
      const pathsHtml = [];
      const selectedSet = this.selectedNodeIds;

      this.connections.forEach((conn) => {
        const fromNodeId = conn.from_node || conn.from;
        const toNodeId = conn.to_node || conn.to;
        const fromNode = this.nodes.find((n) => n.entity_id === fromNodeId);
        const toNode = this.nodes.find((n) => n.entity_id === toNodeId);
        if (!fromNode || !toNode) return;

        const fromBox = this.getNodeBox(fromNode);
        const toBox = this.getNodeBox(toNode);
        const fromPorts = Array.isArray(fromNode.out_ports) ? fromNode.out_ports : [];
        const toPorts = Array.isArray(toNode.in_ports) ? toNode.in_ports : [];
        const outIdx = Math.max(0, fromPorts.findIndex((p) => p.port_id === conn.from_port));
        const inIdx = Math.max(0, toPorts.findIndex((p) => p.port_id === conn.to_port));

        const x1 = fromBox.x + fromBox.width;
        const y1 = fromBox.y + 44 + outIdx * 22;
        const x2 = toBox.x;
        const y2 = toBox.y + 44 + inIdx * 22;

        const dx = Math.max(55, Math.abs(x2 - x1) * 0.45);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        const dType = String(conn.data_type || 'DEFAULT').toUpperCase();
        const dotColor = PORT_COLORS[dType] || PORT_COLORS.DEFAULT;

        const isConnectedToSelected = selectedSet.size > 0 && (selectedSet.has(fromNodeId) || selectedSet.has(toNodeId));
        const baseOpacity = selectedSet.size ? (isConnectedToSelected ? '0.95' : '0.26') : '0.78';
        const strokeWidth = isConnectedToSelected ? 2.2 : 1.6;

        let flowSpindleHtml = '';
        if (isConnectedToSelected) {
          const maxLen = 44;
          flowSpindleHtml = SPINDLE_STEPS.map((st) => {
            const shift = (maxLen - st.len) / 2;
            return `<path class="canvas-topology-wire-flow" d="${d}" pathLength="100" stroke="${dotColor}" stroke-width="${st.width + 0.5}" stroke-opacity="${st.opacity * 1.5}" stroke-dasharray="${st.len} 200" style="--taper-shift: ${shift}px;" />`;
          }).join('');
        }

        pathsHtml.push(`
          <g class="wire-group${isConnectedToSelected ? ' is-highlighted' : ''}" data-wire-from="${escapeHtml(fromNodeId)}" data-wire-to="${escapeHtml(toNodeId)}" data-connection-id="${escapeHtml(conn.connection_id || '')}">
            <path class="canvas-topology-wire-base" d="${d}" stroke="${dotColor}" stroke-width="${strokeWidth}" stroke-opacity="${baseOpacity}" />
            ${flowSpindleHtml}
            <circle cx="${x1}" cy="${y1}" r="3" fill="${dotColor}" opacity="${baseOpacity}" />
            <circle cx="${x2}" cy="${y2}" r="3" fill="${dotColor}" opacity="${baseOpacity}" />
          </g>
        `);
      });

      // 临时拖线预览虚线
      if (this.wiringState) {
        const srcBox = this.getNodeBox(this.wiringState.sourceNode);
        const outPorts = Array.isArray(this.wiringState.sourceNode.out_ports) ? this.wiringState.sourceNode.out_ports : [];
        const outIdx = Math.max(0, outPorts.findIndex((p) => p.port_id === this.wiringState.sourcePort?.port_id));
        const x1 = srcBox.x + srcBox.width;
        const y1 = srcBox.y + 44 + outIdx * 22;
        const x2 = this.wiringState.pointerWorld.x;
        const y2 = this.wiringState.pointerWorld.y;
        const dx = Math.max(45, Math.abs(x2 - x1) * 0.45);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        const color = PORT_COLORS[String(this.wiringState.sourcePort?.data_type || 'ANY').toUpperCase()] || PORT_COLORS.ANY;
        pathsHtml.push(`<path class="gw-canvas-wire-preview" d="${d}" stroke="${color}" stroke-width="2.2" stroke-dasharray="6 4" fill="none" />`);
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
      this.syncSelectionDom();
    }

    toggleNodeSelection(nodeId) {
      if (this.selectedNodeIds.has(nodeId)) {
        this.selectedNodeIds.delete(nodeId);
      } else {
        this.selectedNodeIds.add(nodeId);
      }
      this.selectedNodeId = Array.from(this.selectedNodeIds)[this.selectedNodeIds.size - 1] || null;
      this.syncSelectionDom();
    }

    syncSelectionDom() {
      this.nodesLayerEl?.querySelectorAll('.canvas-workspace-node').forEach((el) => {
        el.classList.toggle('selected', this.selectedNodeIds.has(el.dataset.nodeId));
      });
      this.renderWires();
    }

    onStageMouseDown(e) {
      if (!this.isCanvasActive()) return;
      // 鼠标中键长按：抓手平移画布
      if (e.button === 1) {
        e.preventDefault();
        this.isPanning = true;
        this.panStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
        this.stageEl.classList.add('is-panning');
        return;
      }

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
      if (e.shiftKey || this.wiringState) {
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
      if (this.isPanning) {
        this.panX = this.panStart.panX + (e.clientX - this.panStart.x);
        this.panY = this.panStart.panY + (e.clientY - this.panStart.y);
        this.applyViewportTransform();
        return;
      }

      if (this.wiringState) {
        this.wiringState.pointerWorld = this.clientToWorld(e.clientX, e.clientY);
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
        const newX = Math.max(10, Math.round(origin.x + dx));
        const newY = Math.max(10, Math.round(origin.y + dy));
        node.position = { x: newX, y: newY };
        const el = this.nodesLayerEl?.querySelector?.(`[data-node-id="${escapeSelector(id)}"]`);
        if (el) {
          el.style.left = `${newX}px`;
          el.style.top = `${newY}px`;
        }
      });
      this.renderWires();
    }

    onMouseUp(e) {
      if (this.isPanning) {
        this.isPanning = false;
        this.stageEl?.classList.remove('is-panning');
      }

      if (this.isMarquee) {
        this.isMarquee = false;
        if (this.marqueeEl) this.marqueeEl.hidden = true;
      }

      if (this.wiringState) {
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
        const movedIds = Array.from(this.dragOrigins.keys());
        this.isDraggingNode = false;
        this.activeDragNode = null;
        this.dragOrigins.clear();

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
      if (global.GWCanvasNodeMenu?.isOpen?.()) return;
      if (global.GWSpaceHotbox?.getState?.() === 'open') return;
      if (isTextInputElement(document.activeElement)) return;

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

      // Delete / Backspace 删除选中节点及关联连线
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (this.selectedNodeIds.size > 0) {
          e.preventDefault();
          this.deleteSelectedNodes();
        }
      }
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
    else (global.__gwContextProviderQueue = global.__gwContextProviderQueue || []).push(entry);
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
            if (!global.__gwTestDisableWindowOpen && global.location) {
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
    else (global.__gwSpaceHotboxQueue = global.__gwSpaceHotboxQueue || []).push(entry);
  })();

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => global.CanvasWorkspaceEngine.init());
  } else {
    global.CanvasWorkspaceEngine.init();
  }
})(window);
