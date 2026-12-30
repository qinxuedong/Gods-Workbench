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
/** 画布节点与连线渲染、横幅提示与帮助面板 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible } = registry.shared;
  class Mixin {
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

        // 左键按住端口圆点/端口行直接拖线（阻断节点拖拽与画布框选）
        nodeEl.querySelectorAll('.port-item').forEach((portEl) => {
          portEl.addEventListener('mousedown', (e) => {
            if (e.button === 0 && this.spaceHeld) return; // 放行给舞台抓手平移
            if (e.button !== 0 || e.shiftKey || e.ctrlKey) return;
            e.preventDefault();
            e.stopPropagation();
            this.startPortWiring(node, portEl, e);
          });
        });

        // 多图输入端口数量徽标，点击弹出竖列顺序列表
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
        // 高亮修正：默认未选中连线保持明显透明度；选中连线不透明加粗并带流光，其余进一步弱化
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
  }
  registry.render = Mixin;
})(window);
