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
 */
/**
 * canvas-workspace.js — 智能画布交互式多模态节点编辑器薄入口
 * 装配 web/js/modules/canvas-workspace/* 子模块并暴露 window.CanvasWorkspaceEngine 单例契约。
 */
(function (global) {
  'use strict';
  const registry = (global.GW && global.GW._canvasWorkspaceModules) || {};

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
      // 高阶手势控制器（金色轨迹删节点/断线、拖放替换自动重连）
      this.gestures = null;

      // 多图端口顺序弹层与拖拽状态
      this.portOrderPopoverEl = null;
      this.portOrderState = null;
      this.portOrderDrag = null;
      this.portOrderEscHandler = null;

      // 连线选中/删除状态与一次性提示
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

      // 连线点击命中（选中/删除），mousedown 阻断防止穿透到空白框选
      this.wiresSvgEl.addEventListener('mousedown', (e) => this.onWiresMouseDown(e));
      this.wiresSvgEl.addEventListener('click', (e) => this.onWiresClick(e));

      // 操作提示浮层展开/收起与点击外部关闭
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

  }

  ['catalogLoad', 'wiring', 'portOrder', 'persistenceJobs', 'render', 'interactions'].forEach((key) => {
    const Mixin = registry[key];
    if (!Mixin || !Mixin.prototype) return;
    const descs = Object.getOwnPropertyDescriptors(Mixin.prototype);
    delete descs.constructor;
    Object.defineProperties(CanvasWorkspaceEngine.prototype, descs);
  });

  global.CanvasWorkspaceEngine = new CanvasWorkspaceEngine();

  if (typeof registry.registerIntegrations === 'function') {
    registry.registerIntegrations(global);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => global.CanvasWorkspaceEngine.init());
  } else {
    global.CanvasWorkspaceEngine.init();
  }
})(window);
