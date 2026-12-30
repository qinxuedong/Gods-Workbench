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
/** 画布目录加载、画布装载与节点/连线基础构建 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible } = registry.shared;
  class Mixin {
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
        // 修正：单条容量输入口再次连接时直接替换原连线（文本、首帧图像等默认端口一致）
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
    // 输入端口连线容量（默认 1；null 表示不限）与多图顺序
    // ------------------------------------------------------------------
  }
  registry.catalogLoad = Mixin;
})(window);
