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
 * canvas-gestures.js — 智能画布高阶手势模块（QIN-770）
 * 覆盖：
 * 1. Ctrl + 鼠标左键金色轨迹斜切删除节点及关联端口（CAS 落盘 + 失败回滚）
 * 2. Ctrl + 鼠标右键金色轨迹划断连线（拦截右键菜单 + CAS 落盘 + 失败回滚）
 * 3. 拖放同类型/兼容端口节点悬停高亮 + 黑金确认弹窗原地替换与自动重连 + 取消回弹
 */

(function (global) {
  'use strict';

  const GOLD_TRAIL_COLOR = '#dfc384';
  const MIN_SLASH_LENGTH = 12;
  const MIN_DELETE_DIAGONAL_SPAN = 4;
  const BEZIER_SAMPLE_STEPS = 24;
  const STYLE_ELEMENT_ID = 'gw-canvas-gestures-style';
  const TRAIL_SVG_ID = 'canvasGestureTrailSvg';

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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

  // ------------------------------------------------------------------
  // 2D 几何相交与贝塞尔采样纯函数（同时供运行时与单测调用）
  // ------------------------------------------------------------------
  function cross(o, a, b) {
    return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  }

  function onSegment(p, q, r) {
    return (
      q.x <= Math.max(p.x, r.x) + 1e-6
      && q.x >= Math.min(p.x, r.x) - 1e-6
      && q.y <= Math.max(p.y, r.y) + 1e-6
      && q.y >= Math.min(p.y, r.y) - 1e-6
    );
  }

  function segmentsIntersect(a1, a2, b1, b2) {
    const d1 = cross(a1, a2, b1);
    const d2 = cross(a1, a2, b2);
    const d3 = cross(b1, b2, a1);
    const d4 = cross(b1, b2, a2);

    if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
      return true;
    }
    if (Math.abs(d1) < 1e-6 && onSegment(a1, b1, a2)) return true;
    if (Math.abs(d2) < 1e-6 && onSegment(a1, b2, a2)) return true;
    if (Math.abs(d3) < 1e-6 && onSegment(b1, a1, b2)) return true;
    if (Math.abs(d4) < 1e-6 && onSegment(b1, a2, b2)) return true;
    return false;
  }

  function pointInRect(pt, rect) {
    return (
      pt.x >= rect.x
      && pt.x <= rect.x + rect.width
      && pt.y >= rect.y
      && pt.y <= rect.y + rect.height
    );
  }

  function segmentIntersectsRect(p1, p2, rect) {
    if (pointInRect(p1, rect) || pointInRect(p2, rect)) return true;
    const tl = { x: rect.x, y: rect.y };
    const tr = { x: rect.x + rect.width, y: rect.y };
    const br = { x: rect.x + rect.width, y: rect.y + rect.height };
    const bl = { x: rect.x, y: rect.y + rect.height };
    return (
      segmentsIntersect(p1, p2, tl, tr)
      || segmentsIntersect(p1, p2, tr, br)
      || segmentsIntersect(p1, p2, br, bl)
      || segmentsIntersect(p1, p2, bl, tl)
    );
  }

  function polylineIntersectsRect(points, rect) {
    if (!Array.isArray(points) || points.length < 2) return false;
    for (let i = 1; i < points.length; i += 1) {
      if (segmentIntersectsRect(points[i - 1], points[i], rect)) return true;
    }
    return false;
  }

  function polylineLength(points) {
    if (!Array.isArray(points) || points.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
      total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    return total;
  }

  function isDiagonalSlashTopLeftToBottomRight(points, minSpan = MIN_DELETE_DIAGONAL_SPAN, minLength = MIN_SLASH_LENGTH) {
    if (!Array.isArray(points) || points.length < 2) return false;
    if (polylineLength(points) < minLength) return false;
    const start = points[0];
    const end = points[points.length - 1];
    return (end.x - start.x) >= minSpan && (end.y - start.y) >= minSpan;
  }

  function sampleCubicBezier(p0, p1, p2, p3, steps = BEZIER_SAMPLE_STEPS) {
    const pts = [];
    const n = Math.max(4, Number(steps) || BEZIER_SAMPLE_STEPS);
    for (let i = 0; i <= n; i += 1) {
      const t = i / n;
      const mt = 1 - t;
      const mt2 = mt * mt;
      const t2 = t * t;
      const x = mt2 * mt * p0.x + 3 * mt2 * t * p1.x + 3 * mt * t2 * p2.x + t2 * t * p3.x;
      const y = mt2 * mt * p0.y + 3 * mt2 * t * p1.y + 3 * mt * t2 * p2.y + t2 * t * p3.y;
      pts.push({ x, y });
    }
    return pts;
  }

  function polylineIntersectsBezier(trailPoints, bezierPoints) {
    if (!Array.isArray(trailPoints) || trailPoints.length < 2) return false;
    if (!Array.isArray(bezierPoints) || bezierPoints.length < 2) return false;
    for (let i = 1; i < trailPoints.length; i += 1) {
      const a1 = trailPoints[i - 1];
      const a2 = trailPoints[i];
      for (let j = 1; j < bezierPoints.length; j += 1) {
        if (segmentsIntersect(a1, a2, bezierPoints[j - 1], bezierPoints[j])) {
          return true;
        }
      }
    }
    return false;
  }

  function getConnectionBezierPoints(engine, conn) {
    const fromNodeId = conn.from_node || conn.from;
    const toNodeId = conn.to_node || conn.to;
    const fromNode = engine.nodes.find((n) => n.entity_id === fromNodeId);
    const toNode = engine.nodes.find((n) => n.entity_id === toNodeId);
    if (!fromNode || !toNode) return null;

    const fromBox = engine.getNodeBox(fromNode);
    const toBox = engine.getNodeBox(toNode);
    const fromPorts = Array.isArray(fromNode.out_ports) ? fromNode.out_ports : [];
    const toPorts = Array.isArray(toNode.in_ports) ? toNode.in_ports : [];
    const outIdx = Math.max(0, fromPorts.findIndex((p) => p.port_id === conn.from_port));
    const inIdx = Math.max(0, toPorts.findIndex((p) => p.port_id === conn.to_port));

    const x1 = fromBox.x + fromBox.width;
    const y1 = fromBox.y + 44 + outIdx * 22;
    const x2 = toBox.x;
    const y2 = toBox.y + 44 + inIdx * 22;
    const dx = Math.max(55, Math.abs(x2 - x1) * 0.45);

    return sampleCubicBezier(
      { x: x1, y: y1 },
      { x: x1 + dx, y: y1 },
      { x: x2 - dx, y: y2 },
      { x: x2, y: y2 },
      BEZIER_SAMPLE_STEPS
    );
  }

  // ------------------------------------------------------------------
  // 节点替换兼容性判定与端口自动匹配迁移规划（AC3）
  // ------------------------------------------------------------------
  function pickMatchedPort(candidatePorts, sourcePortId, sourcePortType, sourceIndex, usedPortIds) {
    if (!Array.isArray(candidatePorts) || !candidatePorts.length) return null;
    // 1. 优先同名 port_id 且类型兼容
    const byId = candidatePorts.find((p) => p.port_id === sourcePortId && portsCompatible(sourcePortType, p.data_type));
    if (byId) return byId;

    // 2. 其次同序号且类型兼容
    if (sourceIndex >= 0 && sourceIndex < candidatePorts.length) {
      const byIdx = candidatePorts[sourceIndex];
      if (byIdx && portsCompatible(sourcePortType, byIdx.data_type)) return byIdx;
    }

    // 3. 其次优先选择尚未占用的同类型精确匹配端口
    const normalizedType = String(sourcePortType || 'ANY').toUpperCase();
    const exactUnused = candidatePorts.find(
      (p) => !usedPortIds.has(p.port_id) && String(p.data_type || 'ANY').toUpperCase() === normalizedType
    );
    if (exactUnused) return exactUnused;

    // 4. 其次未占用的兼容端口（含 ANY/DEFAULT）
    const compatUnused = candidatePorts.find(
      (p) => !usedPortIds.has(p.port_id) && portsCompatible(sourcePortType, p.data_type)
    );
    if (compatUnused) return compatUnused;

    // 5. 兜底：任意兼容端口
    return candidatePorts.find((p) => portsCompatible(sourcePortType, p.data_type)) || null;
  }

  function canReplaceNode(sourceNodeA, targetNodeB, connections = []) {
    if (!sourceNodeA || !targetNodeB) return { ok: false, reason: 'missing_node' };
    if (sourceNodeA.entity_id === targetNodeB.entity_id) return { ok: false, reason: 'same_node' };
    if (sourceNodeA.kind === 'scene_swimlane' || targetNodeB.kind === 'scene_swimlane') {
      return { ok: false, reason: 'swimlane_not_replaceable' };
    }

    const targetId = targetNodeB.entity_id;
    const sourceId = sourceNodeA.entity_id;
    const allTargetEdges = connections.filter(
      (c) => (c.from_node || c.from) === targetId || (c.to_node || c.to) === targetId
    );
    if (!allTargetEdges.length) {
      return { ok: false, reason: 'target_unconnected' };
    }

    const bInPorts = Array.isArray(targetNodeB.in_ports) ? targetNodeB.in_ports : [];
    const bOutPorts = Array.isArray(targetNodeB.out_ports) ? targetNodeB.out_ports : [];
    const aInPorts = Array.isArray(sourceNodeA.in_ports) ? sourceNodeA.in_ports : [];
    const aOutPorts = Array.isArray(sourceNodeA.out_ports) ? sourceNodeA.out_ports : [];

    const incomingPlan = [];
    const outgoingPlan = [];
    const usedInPorts = new Set();
    const usedOutPorts = new Set();

    for (const conn of allTargetEdges) {
      const fromId = conn.from_node || conn.from;
      const toId = conn.to_node || conn.to;
      // 跳过 A 与 B 之间的内部直连，避免替换后产生 A -> A 自环
      if (fromId === sourceId || toId === sourceId) continue;

      if (toId === targetId) {
        const bIdx = bInPorts.findIndex((p) => p.port_id === conn.to_port);
        const bPort = bIdx >= 0 ? bInPorts[bIdx] : null;
        const portType = bPort?.data_type || conn.data_type || 'ANY';
        const matched = pickMatchedPort(aInPorts, conn.to_port, portType, bIdx, usedInPorts);
        if (!matched) {
          return { ok: false, reason: 'incompatible_input_port', failedConnection: conn };
        }
        usedInPorts.add(matched.port_id);
        incomingPlan.push({
          connection: conn,
          newToPort: matched.port_id,
          dataType: conn.data_type || matched.data_type || portType,
        });
      }

      if (fromId === targetId) {
        const bIdx = bOutPorts.findIndex((p) => p.port_id === conn.from_port);
        const bPort = bIdx >= 0 ? bOutPorts[bIdx] : null;
        const portType = bPort?.data_type || conn.data_type || 'ANY';
        const matched = pickMatchedPort(aOutPorts, conn.from_port, portType, bIdx, usedOutPorts);
        if (!matched) {
          return { ok: false, reason: 'incompatible_output_port', failedConnection: conn };
        }
        usedOutPorts.add(matched.port_id);
        outgoingPlan.push({
          connection: conn,
          newFromPort: matched.port_id,
          dataType: conn.data_type || matched.data_type || portType,
        });
      }
    }

    const sameKind = sourceNodeA.kind === targetNodeB.kind;
    if (!sameKind && incomingPlan.length === 0 && outgoingPlan.length === 0) {
      // A 与 B 仅有彼此直连且类型不同，校验端口集合兼容性
      const hasCompatIn = bInPorts.every((bp) => aInPorts.some((ap) => portsCompatible(bp.data_type, ap.data_type)));
      const hasCompatOut = bOutPorts.every((bp) => aOutPorts.some((ap) => portsCompatible(bp.data_type, ap.data_type)));
      if (!hasCompatIn || !hasCompatOut || (aInPorts.length === 0 && aOutPorts.length === 0)) {
        return { ok: false, reason: 'incompatible_ports' };
      }
    }

    return {
      ok: true,
      sameKind,
      incomingPlan,
      outgoingPlan,
      droppedSelfEdges: allTargetEdges.length - incomingPlan.length - outgoingPlan.length,
    };
  }

  function injectGestureStyles() {
    if (typeof document === 'undefined' || !document.head) return;
    if (document.getElementById(STYLE_ELEMENT_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ELEMENT_ID;
    style.textContent = `
      .gw-canvas-gesture-trail-svg {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
        z-index: 35;
        overflow: visible;
      }
      .gw-canvas-gesture-trail-underlay {
        fill: none;
        stroke: rgb(8 10 14 / 0.72);
        stroke-linecap: round;
        stroke-linejoin: round;
      }
      [data-theme="light"] .gw-canvas-gesture-trail-underlay {
        stroke: rgb(42 32 10 / 0.52);
      }
      .gw-canvas-gesture-trail-path {
        fill: none;
        stroke: ${GOLD_TRAIL_COLOR};
        stroke-linecap: round;
        stroke-linejoin: round;
        filter: drop-shadow(0 0 6px rgb(223 195 132 / 0.85));
      }
      .canvas-workspace-node.is-slash-delete-target {
        outline: 2px solid ${GOLD_TRAIL_COLOR} !important;
        box-shadow: 0 0 0 3px rgb(223 195 132 / 0.32), 0 0 18px rgb(244 63 94 / 0.45) !important;
      }
      [data-theme="light"] .canvas-workspace-node.is-slash-delete-target {
        outline: 2px solid #b45309 !important;
        box-shadow: 0 0 0 3px rgb(217 119 6 / 0.28), 0 0 14px rgb(220 38 38 / 0.35) !important;
      }
      .canvas-workspace-node.is-replace-drop-target {
        outline: 2px solid ${GOLD_TRAIL_COLOR} !important;
        box-shadow: 0 0 0 4px rgb(223 195 132 / 0.35), 0 0 22px rgb(223 195 132 / 0.5) !important;
      }
      [data-theme="light"] .canvas-workspace-node.is-replace-drop-target {
        outline: 2px solid #9a6b16 !important;
        box-shadow: 0 0 0 4px rgb(180 128 32 / 0.28) !important;
      }
      .gw-canvas-replace-badge {
        position: absolute;
        top: -26px;
        left: 50%;
        transform: translateX(-50%);
        padding: 2px 9px;
        border-radius: 999px;
        font-size: var(--gw-type-label-md);
        font-weight: 600;
        white-space: nowrap;
        pointer-events: none;
        background: rgb(16 19 27 / 0.96);
        color: ${GOLD_TRAIL_COLOR};
        border: 1px solid rgb(223 195 132 / 0.7);
        box-shadow: 0 4px 12px rgb(0 0 0 / 0.45);
        z-index: 40;
      }
      [data-theme="light"] .gw-canvas-replace-badge {
        background: rgb(255 251 235 / 0.98);
        color: #78350f;
        border-color: rgb(180 128 32 / 0.7);
      }
      .wire-group.is-slash-cut-target .canvas-topology-wire-base {
        stroke: ${GOLD_TRAIL_COLOR} !important;
        stroke-width: 3.4px !important;
        stroke-opacity: 1 !important;
        filter: drop-shadow(0 0 6px rgb(223 195 132 / 0.85));
      }
      [data-theme="light"] .wire-group.is-slash-cut-target .canvas-topology-wire-base {
        stroke: #b45309 !important;
        stroke-width: 3.6px !important;
        stroke-opacity: 1 !important;
        filter: drop-shadow(0 0 4px rgb(180 83 9 / 0.42));
      }
      .gw-canvas-replace-dialog-backdrop {
        position: fixed;
        inset: 0;
        z-index: 1050;
        background: rgb(5 7 11 / 0.62);
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 16px;
      }
      [data-theme="light"] .gw-canvas-replace-dialog-backdrop {
        background: rgb(15 23 42 / 0.36);
      }
      .gw-canvas-replace-dialog {
        width: min(calc(100vw - 32px), 440px);
        border-radius: 12px;
        border: 1px solid rgb(223 195 132 / 0.48);
        background: var(--gw-surface-overlay, rgb(16 19 27));
        color: var(--text-main, rgb(241 245 249));
        box-shadow: 0 22px 54px rgb(0 0 0 / 0.62);
        padding: 18px 20px;
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      [data-theme="light"] .gw-canvas-replace-dialog {
        background: var(--gw-surface-overlay, #ffffff);
        color: var(--text-main, #0f172a);
        border-color: rgb(180 128 32 / 0.55);
        box-shadow: 0 20px 44px rgb(15 23 42 / 0.18);
      }
      .gw-canvas-replace-dialog-title {
        font-size: var(--gw-type-section);
        font-weight: 700;
        color: var(--gw-warning, ${GOLD_TRAIL_COLOR});
        margin: 0;
      }
      [data-theme="light"] .gw-canvas-replace-dialog-title {
        color: #854d0e;
      }
      .gw-canvas-replace-dialog-body {
        font-size: var(--gw-type-body-sm);
        line-height: 1.55;
        color: var(--text-dim, rgb(203 213 225));
        margin: 0;
      }
      [data-theme="light"] .gw-canvas-replace-dialog-body {
        color: #334155;
      }
      .gw-canvas-replace-dialog-actions {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        margin-top: 4px;
      }
      .gw-canvas-replace-btn {
        padding: 7px 14px;
        border-radius: 8px;
        font-size: var(--gw-type-body-sm);
        font-weight: 600;
        cursor: pointer;
        border: 1px solid rgb(148 163 184 / 0.35);
        background: transparent;
        color: var(--text-main, rgb(226 232 240));
      }
      [data-theme="light"] .gw-canvas-replace-btn {
        color: #1e293b;
        border-color: rgb(148 163 184 / 0.55);
      }
      .gw-canvas-replace-btn.is-primary {
        border-color: ${GOLD_TRAIL_COLOR};
        background: linear-gradient(135deg, #dfc384, #c5a358);
        color: #0b0d13;
      }
      .gw-canvas-replace-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
      }
    `;
    document.head.appendChild(style);
  }

  // ------------------------------------------------------------------
  // 画布高阶手势控制器
  // ------------------------------------------------------------------
  class CanvasGestureController {
    constructor(engine) {
      this.engine = engine;
      this.trailSvgEl = null;
      this.slashState = null;
      this.suppressNextContextMenu = false;
      this.replaceHoverTarget = null;
      this.replaceDialogState = null;
      this.gestureEpoch = 0;
      this._boundKeyUp = (e) => this.handleKeyUp(e);
      this._boundBlur = () => this.cancelSlash();

      injectGestureStyles();
      this.ensureTrailSvg();
      window.addEventListener('keyup', this._boundKeyUp);
      window.addEventListener('blur', this._boundBlur);
    }

    ensureTrailSvg() {
      const host = this.engine.viewportEl || this.engine.stageEl;
      if (!host) return null;
      if (this.trailSvgEl && this.trailSvgEl.parentNode === host) {
        return this.trailSvgEl;
      }
      let existing = document.getElementById(TRAIL_SVG_ID);
      if (!existing) {
        existing = typeof document.createElementNS === 'function'
          ? document.createElementNS('http://www.w3.org/2000/svg', 'svg')
          : document.createElement('svg');
        existing.id = TRAIL_SVG_ID;
        existing.setAttribute('id', TRAIL_SVG_ID);
        existing.setAttribute('class', 'gw-canvas-gesture-trail-svg');
        existing.style.position = 'absolute';
        existing.style.inset = '0';
        existing.style.width = '100%';
        existing.style.height = '100%';
        existing.style.pointerEvents = 'none';
        existing.style.zIndex = '35';
        existing.style.overflow = 'visible';
        host.appendChild(existing);
      }
      this.trailSvgEl = existing;
      return existing;
    }

    createCommitToken() {
      return {
        canvasId: this.engine.currentCanvasId,
        canvasLoadSeq: this.engine.canvasLoadSeq,
        epoch: this.gestureEpoch,
      };
    }

    isCommitTokenActive(token) {
      return Boolean(
        token
        && token.canvasId === this.engine.currentCanvasId
        && token.canvasLoadSeq === this.engine.canvasLoadSeq
        && token.epoch === this.gestureEpoch
      );
    }

    snapshotTopology() {
      return {
        nodes: JSON.parse(JSON.stringify(this.engine.nodes)),
        connections: JSON.parse(JSON.stringify(this.engine.connections)),
        selectedNodeId: this.engine.selectedNodeId,
        selectedNodeIds: new Set(this.engine.selectedNodeIds),
        isDirty: this.engine.isDirty,
      };
    }

    restoreTopologySnapshot(snapshot) {
      if (!snapshot) return;
      this.engine.nodes = snapshot.nodes;
      this.engine.connections = snapshot.connections;
      this.engine.selectedNodeId = snapshot.selectedNodeId;
      this.engine.selectedNodeIds = new Set(snapshot.selectedNodeIds);
      this.engine.isDirty = snapshot.isDirty;
      this.engine.recomputeAllSwimlaneBounds();
      this.engine.render();
    }

    // ------------------------------------------------------------------
    // AC1 / AC2：Ctrl + 左键斜切删节点 & Ctrl + 右键划断连线
    // ------------------------------------------------------------------
    handleMouseDown(e) {
      if (!this.engine.isCanvasActive()) return false;
      if (this.replaceDialogState) return false;
      if (!e.ctrlKey || e.shiftKey || e.altKey) return false;
      if (e.button !== 0 && e.button !== 2) return false;

      e.preventDefault();
      e.stopPropagation();

      const mode = e.button === 0 ? 'delete-nodes' : 'cut-wires';
      if (mode === 'cut-wires') {
        this.suppressNextContextMenu = true;
      }

      const startWorld = this.engine.clientToWorld(e.clientX, e.clientY);
      this.slashState = {
        mode,
        points: [startWorld],
        hitNodeIds: new Set(),
        hitConnectionIds: new Set(),
      };
      this.renderSlashTrail();
      return true;
    }

    handleMouseMove(e) {
      if (!this.slashState) return false;
      // 拖动途中松开 Ctrl → 立即撤销轨迹且不改拓扑
      if (!e.ctrlKey) {
        this.cancelSlash();
        return true;
      }

      const pt = this.engine.clientToWorld(e.clientX, e.clientY);
      const pts = this.slashState.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
        pts.push(pt);
      }

      if (this.slashState.mode === 'delete-nodes') {
        this.updateSlashDeleteHits();
      } else {
        this.updateSlashCutHits();
      }
      this.renderSlashTrail();
      return true;
    }

    handleMouseUp(e) {
      if (!this.slashState) return false;
      const state = this.slashState;
      if (e && typeof e.clientX === 'number' && typeof e.clientY === 'number') {
        const endPt = this.engine.clientToWorld(e.clientX, e.clientY);
        const last = state.points[state.points.length - 1];
        if (!last || Math.hypot(endPt.x - last.x, endPt.y - last.y) >= 1) {
          state.points.push(endPt);
        }
        if (state.mode === 'delete-nodes') {
          this.updateSlashDeleteHits();
        } else {
          this.updateSlashCutHits();
        }
      }

      const hitNodes = new Set(state.hitNodeIds);
      const hitConns = new Set(state.hitConnectionIds);
      this.clearSlashVisuals();
      this.slashState = null;

      if (state.mode === 'delete-nodes' && hitNodes.size > 0) {
        this.commitSlashDeleteNodes(hitNodes);
      } else if (state.mode === 'cut-wires' && hitConns.size > 0) {
        this.commitSlashCutWires(hitConns);
      }
      return true;
    }

    handleContextMenu(e) {
      if (this.slashState?.mode === 'cut-wires' || this.suppressNextContextMenu || (e.ctrlKey && !e.shiftKey && !e.altKey)) {
        e.preventDefault();
        e.stopPropagation();
        this.suppressNextContextMenu = false;
        return true;
      }
      return false;
    }

    handleKeyDown(e) {
      if (e.key === 'Escape') {
        if (this.slashState) {
          e.preventDefault();
          this.cancelSlash();
          return true;
        }
        if (this.replaceDialogState && !this.replaceDialogState.submitting) {
          e.preventDefault();
          this.cancelReplaceDialog();
          return true;
        }
      }
      return false;
    }

    handleKeyUp(e) {
      if (e.key === 'Control' && this.slashState) {
        this.cancelSlash();
      }
    }

    updateSlashDeleteHits() {
      const nextHits = new Set();
      if (this.slashState && isDiagonalSlashTopLeftToBottomRight(this.slashState.points)) {
        this.engine.nodes.forEach((node) => {
          if (node.kind === 'scene_swimlane') return;
          const box = this.engine.getNodeBox(node);
          if (polylineIntersectsRect(this.slashState.points, box)) {
            nextHits.add(node.entity_id);
          }
        });
      }
      this.slashState.hitNodeIds = nextHits;
      this.syncSlashNodeHighlights();
    }

    updateSlashCutHits() {
      const nextHits = new Set();
      if (this.slashState && polylineLength(this.slashState.points) >= MIN_SLASH_LENGTH) {
        this.engine.connections.forEach((conn, idx) => {
          const bezierPts = getConnectionBezierPoints(this.engine, conn);
          if (!bezierPts) return;
          if (polylineIntersectsBezier(this.slashState.points, bezierPts)) {
            const key = String(conn.connection_id || `__idx_${idx}`);
            nextHits.add(key);
          }
        });
      }
      this.slashState.hitConnectionIds = nextHits;
      this.engine.renderWires();
    }

    getHighlightedCutConnectionIds() {
      if (this.slashState && this.slashState.mode === 'cut-wires') {
        return this.slashState.hitConnectionIds;
      }
      return null;
    }

    syncSlashNodeHighlights() {
      const hitIds = this.slashState?.mode === 'delete-nodes' ? this.slashState.hitNodeIds : new Set();
      this.engine.nodesLayerEl?.querySelectorAll('.canvas-workspace-node').forEach((el) => {
        const isHit = hitIds.has(el.dataset.nodeId);
        el.classList.toggle('is-slash-delete-target', isHit);
        if (isHit) {
          el.dataset.gestureHit = 'delete';
        } else if (el.dataset.gestureHit === 'delete') {
          el.setAttribute('data-gesture-hit', '');
        }
      });
    }

    renderSlashTrail() {
      const svg = this.ensureTrailSvg();
      if (!svg) return;
      if (!this.slashState || !this.slashState.points.length) {
        svg.innerHTML = '';
        svg.setAttribute('data-gesture-mode', '');
        return;
      }
      const pts = this.slashState.points;
      const d = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${Number(p.x).toFixed(1)} ${Number(p.y).toFixed(1)}`).join(' ');
      const zoom = Math.max(0.25, Number(this.engine.zoom) || 1);
      const strokeWidth = Number((3.2 / zoom).toFixed(2));
      const underlayWidth = Number((6.2 / zoom).toFixed(2));
      svg.setAttribute('data-gesture-mode', this.slashState.mode);
      svg.innerHTML = `
        <path class="gw-canvas-gesture-trail-underlay" d="${d}" stroke-width="${underlayWidth}" />
        <path class="gw-canvas-gesture-trail-path" d="${d}" stroke="${GOLD_TRAIL_COLOR}" stroke-width="${strokeWidth}" />
      `;
    }

    clearSlashVisuals() {
      if (this.trailSvgEl) {
        this.trailSvgEl.innerHTML = '';
        this.trailSvgEl.setAttribute('data-gesture-mode', '');
      }
      this.engine.nodesLayerEl?.querySelectorAll('.canvas-workspace-node.is-slash-delete-target').forEach((el) => {
        el.classList.remove('is-slash-delete-target');
        if (el.dataset.gestureHit === 'delete') {
          el.setAttribute('data-gesture-hit', '');
        }
      });
      if (this.slashState?.mode === 'cut-wires') {
        this.slashState.hitConnectionIds.clear();
        this.engine.renderWires();
      }
    }

    cancelSlash() {
      if (!this.slashState) return;
      this.clearSlashVisuals();
      this.slashState = null;
    }

    async commitSlashDeleteNodes(hitNodeIds) {
      const snapshot = this.snapshotTopology();
      this.engine.nodes = this.engine.nodes.filter((n) => !hitNodeIds.has(n.entity_id));
      this.engine.connections = this.engine.connections.filter((c) => (
        !hitNodeIds.has(c.from_node || c.from) && !hitNodeIds.has(c.to_node || c.to)
      ));
      this.engine.nodes.forEach((n) => {
        if (n.kind === 'scene_swimlane' && Array.isArray(n.params?.member_ids)) {
          n.params.member_ids = n.params.member_ids.filter((id) => !hitNodeIds.has(id));
        }
      });
      hitNodeIds.forEach((id) => this.engine.selectedNodeIds.delete(id));
      if (hitNodeIds.has(this.engine.selectedNodeId)) {
        this.engine.selectedNodeId = Array.from(this.engine.selectedNodeIds)[0] || null;
      }
      this.engine.recomputeAllSwimlaneBounds();
      this.engine.markDirty();
      this.engine.render();

      if (!this.engine.currentCanvasId) return { ok: true, localOnly: true };
      const token = this.createCommitToken();
      const saveRes = await this.engine.saveTopology();
      if (saveRes?.cancelled || !this.isCommitTokenActive(token)) {
        return { ok: false, cancelled: true, stale: true };
      }
      if (!saveRes?.ok) {
        this.restoreTopologySnapshot(snapshot);
        if (saveRes?.error === '正在保存中') {
          this.engine.showBanner('info', '当前有拓扑正在保存，本次操作未生效，请稍后重试。');
          return saveRes;
        }
        const kind = saveRes?.status === 409 ? 'conflict' : 'error';
        const baseMsg = saveRes?.message || '斜切删除节点保存失败';
        this.engine.showBanner(
          kind,
          `${baseMsg}，已回滚本地拓扑。`,
          saveRes?.status === 409
            ? { actionLabel: '重新加载服务端版本', onAction: () => this.engine.loadAndRenderCanvas(this.engine.currentCanvasId, this.engine.currentCanvasMeta) }
            : {}
        );
        return saveRes;
      }
      this.engine.renderWires();
      return saveRes;
    }

    async commitSlashCutWires(hitConnectionIds) {
      const snapshot = this.snapshotTopology();
      this.engine.connections = this.engine.connections.filter((conn, idx) => {
        const key = String(conn.connection_id || `__idx_${idx}`);
        return !hitConnectionIds.has(key);
      });
      this.engine.markDirty();
      this.engine.renderWires();

      if (!this.engine.currentCanvasId) return { ok: true, localOnly: true };
      const token = this.createCommitToken();
      const saveRes = await this.engine.saveTopology();
      if (saveRes?.cancelled || !this.isCommitTokenActive(token)) {
        return { ok: false, cancelled: true, stale: true };
      }
      if (!saveRes?.ok) {
        this.restoreTopologySnapshot(snapshot);
        if (saveRes?.error === '正在保存中') {
          this.engine.showBanner('info', '当前有拓扑正在保存，本次操作未生效，请稍后重试。');
          return saveRes;
        }
        const kind = saveRes?.status === 409 ? 'conflict' : 'error';
        const baseMsg = saveRes?.message || '划断连线保存失败';
        this.engine.showBanner(
          kind,
          `${baseMsg}，已回滚本地拓扑。`,
          saveRes?.status === 409
            ? { actionLabel: '重新加载服务端版本', onAction: () => this.engine.loadAndRenderCanvas(this.engine.currentCanvasId, this.engine.currentCanvasMeta) }
            : {}
        );
        return saveRes;
      }
      this.engine.renderWires();
      return saveRes;
    }

    // ------------------------------------------------------------------
    // AC3：拖放同类型/兼容端口节点替换 + 黑金确认弹窗 + 自动重连
    // ------------------------------------------------------------------
    handleNodeDragMove(primaryNode, dragOrigins, clientX, clientY) {
      if (!primaryNode || !dragOrigins || dragOrigins.size !== 1 || primaryNode.kind === 'scene_swimlane') {
        this.clearReplaceHoverTarget();
        return null;
      }

      const draggedBox = this.engine.getNodeBox(primaryNode);
      const pointerWorld = (typeof clientX === 'number' && typeof clientY === 'number')
        ? this.engine.clientToWorld(clientX, clientY)
        : null;

      let bestCandidate = null;
      let bestScore = 0;

      for (const node of this.engine.nodes) {
        if (node.entity_id === primaryNode.entity_id || node.kind === 'scene_swimlane') continue;
        const targetBox = this.engine.getNodeBox(node);
        const overlapW = Math.min(draggedBox.x + draggedBox.width, targetBox.x + targetBox.width) - Math.max(draggedBox.x, targetBox.x);
        const overlapH = Math.min(draggedBox.y + draggedBox.height, targetBox.y + targetBox.height) - Math.max(draggedBox.y, targetBox.y);
        const pointerInside = pointerWorld ? pointInRect(pointerWorld, targetBox) : false;
        const overlapArea = overlapW > 0 && overlapH > 0 ? overlapW * overlapH : 0;
        if (overlapArea <= 0 && !pointerInside) continue;

        const check = canReplaceNode(primaryNode, node, this.engine.connections);
        if (!check.ok) continue;

        const score = overlapArea + (pointerInside ? 100000 : 0);
        if (score > bestScore) {
          bestScore = score;
          bestCandidate = {
            sourceNode: primaryNode,
            targetNode: node,
            plan: check,
            originPos: Object.assign({}, dragOrigins.get(primaryNode.entity_id)),
          };
        }
      }

      if (bestCandidate) {
        this.setReplaceHoverTarget(bestCandidate);
      } else {
        this.clearReplaceHoverTarget();
      }
      return bestCandidate;
    }

    setReplaceHoverTarget(candidate) {
      const prevId = this.replaceHoverTarget?.targetNode?.entity_id || null;
      const nextId = candidate?.targetNode?.entity_id || null;
      this.replaceHoverTarget = candidate;
      if (prevId === nextId) return;

      this.clearReplaceHoverDom();
      if (!nextId) return;
      const targetEl = this.engine.nodesLayerEl?.querySelector?.(`[data-node-id="${escapeSelector(nextId)}"]`);
      if (targetEl) {
        targetEl.classList.add('is-replace-drop-target');
        targetEl.dataset.gestureHit = 'replace-target';
        const badge = document.createElement('div');
        badge.className = 'gw-canvas-replace-badge';
        badge.textContent = '释放以替换并自动重连';
        targetEl.appendChild(badge);
      }
    }

    clearReplaceHoverDom() {
      this.engine.nodesLayerEl?.querySelectorAll('.canvas-workspace-node.is-replace-drop-target').forEach((el) => {
        el.classList.remove('is-replace-drop-target');
        if (el.dataset.gestureHit === 'replace-target') {
          el.setAttribute('data-gesture-hit', '');
        }
        el.querySelectorAll('.gw-canvas-replace-badge').forEach((b) => {
          if (b.parentNode) b.parentNode.removeChild(b);
        });
      });
    }

    clearReplaceHoverTarget() {
      this.replaceHoverTarget = null;
      this.clearReplaceHoverDom();
    }

    handleNodeDragEnd(primaryNode) {
      if (!this.replaceHoverTarget || !primaryNode) return false;
      if (this.replaceHoverTarget.sourceNode.entity_id !== primaryNode.entity_id) {
        this.clearReplaceHoverTarget();
        return false;
      }
      const candidate = this.replaceHoverTarget;
      this.clearReplaceHoverTarget();
      this.openReplaceConfirmDialog(candidate);
      return true;
    }

    openReplaceConfirmDialog(candidate) {
      this.closeReplaceDialogDom();
      const { sourceNode, targetNode, plan, originPos } = candidate;
      const inCount = plan.incomingPlan.length;
      const outCount = plan.outgoingPlan.length;

      const backdrop = document.createElement('div');
      backdrop.className = 'gw-canvas-replace-dialog-backdrop';
      backdrop.setAttribute('data-gesture-dialog', 'replace-node');
      backdrop.setAttribute('data-floating-surface', 'gw-canvas-replace-dialog');
      backdrop.setAttribute('data-floating-kind', 'modal');
      backdrop.setAttribute('data-floating-content', '.gw-canvas-replace-dialog');
      backdrop.setAttribute('data-floating-dismiss', 'outside');
      backdrop.setAttribute('data-floating-escape', 'close-only');

      backdrop.innerHTML = `
        <div class="gw-canvas-replace-dialog" role="dialog" aria-modal="true" aria-labelledby="gwCanvasReplaceDialogTitle" data-floating-content="true">
          <h3 id="gwCanvasReplaceDialogTitle" class="gw-canvas-replace-dialog-title">确认替换节点并自动重连</h3>
          <p class="gw-canvas-replace-dialog-body">
            将使用 <strong>${escapeHtml(sourceNode.title || sourceNode.entity_id)}</strong> 原地替换
            <strong>${escapeHtml(targetNode.title || targetNode.entity_id)}</strong>，并按端口类型与序号自动迁移
            ${inCount} 条入边与 ${outCount} 条出边。
          </p>
          <div class="gw-canvas-replace-dialog-actions">
            <button type="button" class="gw-canvas-replace-btn" data-replace-action="cancel" data-floating-close="true">取消</button>
            <button type="button" class="gw-canvas-replace-btn is-primary" data-replace-action="confirm">确认替换并重连</button>
          </div>
        </div>
      `;

      const panelEl = backdrop.querySelector('.gw-canvas-replace-dialog');
      const cancelBtn = backdrop.querySelector('[data-replace-action="cancel"]');
      const confirmBtn = backdrop.querySelector('[data-replace-action="confirm"]');

      const dialogState = {
        backdropEl: backdrop,
        panelEl,
        cancelBtn,
        confirmBtn,
        sourceNode,
        targetNode,
        plan,
        originPos,
        submitting: false,
        unregisterFloating: null,
        releaseClickGuard: null,
        releaseClickTimer: null,
      };
      this.replaceDialogState = dialogState;

      const cleanupReleaseGuard = () => {
        if (dialogState.releaseClickGuard) {
          window.removeEventListener?.('click', dialogState.releaseClickGuard, true);
          dialogState.releaseClickGuard = null;
        }
        if (dialogState.releaseClickTimer) {
          clearTimeout(dialogState.releaseClickTimer);
          dialogState.releaseClickTimer = null;
        }
      };

      // 拖拽松手（mouseup）后浏览器会紧随派发同一次拖拽的原生 click（target 为拖拽节点/舞台，落在弹窗外部）。
      // 在 window 捕获阶段（早于 document 捕获阶段的 FloatingDismissal.handleClick）拦截该次拖拽释放 click，
      // 防止刚弹出的确认框被误判为外部点击瞬间关闭；用户主动点击遮罩或弹窗按钮时 target 在 backdrop 内，直接放行。
      dialogState.releaseClickGuard = (e) => {
        cleanupReleaseGuard();
        if (this.replaceDialogState !== dialogState) return;
        const target = e?.target;
        const insideBackdrop = Boolean(target && (target === backdrop || backdrop.contains?.(target)));
        if (!insideBackdrop) {
          e.preventDefault?.();
          e.stopImmediatePropagation?.();
        }
      };
      window.addEventListener?.('click', dialogState.releaseClickGuard, true);
      dialogState.releaseClickTimer = setTimeout(cleanupReleaseGuard, 250);

      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop && !this.replaceDialogState?.submitting) {
          this.cancelReplaceDialog();
        }
      });
      cancelBtn?.addEventListener('click', () => {
        if (!this.replaceDialogState?.submitting) {
          this.cancelReplaceDialog();
        }
      });
      confirmBtn?.addEventListener('click', () => {
        this.confirmReplaceDialog();
      });

      document.body.appendChild(backdrop);

      if (global.FloatingDismissal && typeof global.FloatingDismissal.register === 'function') {
        dialogState.unregisterFloating = global.FloatingDismissal.register(backdrop, {
          surface: 'gw-canvas-replace-dialog',
          kind: 'modal',
          content: panelEl || '.gw-canvas-replace-dialog',
          beforeClose: () => !(this.replaceDialogState === dialogState && dialogState.submitting),
          close: () => {
            if (this.replaceDialogState === dialogState && !dialogState.submitting) {
              this.cancelReplaceDialog();
            }
          },
        });
      }

      confirmBtn?.focus?.();
    }

    closeReplaceDialogDom() {
      const state = this.replaceDialogState;
      this.replaceDialogState = null;
      if (state?.releaseClickGuard) {
        window.removeEventListener?.('click', state.releaseClickGuard, true);
        state.releaseClickGuard = null;
      }
      if (state?.releaseClickTimer) {
        clearTimeout(state.releaseClickTimer);
        state.releaseClickTimer = null;
      }
      if (state?.unregisterFloating) {
        try {
          state.unregisterFloating();
        } catch (_) {}
      }
      if (state?.backdropEl?.parentNode) {
        state.backdropEl.parentNode.removeChild(state.backdropEl);
      }
    }

    cancelReplaceDialog() {
      if (!this.replaceDialogState) return;
      const { sourceNode, originPos } = this.replaceDialogState;
      this.closeReplaceDialogDom();
      // 取消替换：节点 A 回弹原位，不做拓扑修改
      const liveNode = this.engine.nodes.find((n) => n.entity_id === sourceNode.entity_id);
      if (liveNode && originPos) {
        liveNode.position = { x: originPos.x, y: originPos.y };
      }
      this.engine.render();
    }

    async confirmReplaceDialog() {
      if (!this.replaceDialogState || this.replaceDialogState.submitting) return null;
      const state = this.replaceDialogState;
      state.submitting = true;
      if (state.confirmBtn) {
        state.confirmBtn.disabled = true;
        state.confirmBtn.setAttribute('aria-busy', 'true');
        state.confirmBtn.textContent = '保存中…';
      }
      if (state.cancelBtn) {
        state.cancelBtn.disabled = true;
      }

      const { sourceNode, targetNode, plan, originPos } = state;
      // 先将节点 A 暂回原位后再拍快照，确保保存失败回滚时节点 A 回到拖放前原位
      const liveSource = this.engine.nodes.find((n) => n.entity_id === sourceNode.entity_id);
      const liveTarget = this.engine.nodes.find((n) => n.entity_id === targetNode.entity_id);
      if (!liveSource || !liveTarget) {
        this.closeReplaceDialogDom();
        return { ok: false, error: '节点已不存在' };
      }
      liveSource.position = { x: originPos.x, y: originPos.y };
      const snapshot = this.snapshotTopology();

      // 执行原地替换与端口重连
      const targetPos = { x: liveTarget.position?.x || 0, y: liveTarget.position?.y || 0 };
      const sourceId = liveSource.entity_id;
      const targetId = liveTarget.entity_id;

      liveSource.position = targetPos;
      this.engine.nodes = this.engine.nodes.filter((n) => n.entity_id !== targetId);
      this.engine.nodes.forEach((n) => {
        if (n.kind === 'scene_swimlane' && Array.isArray(n.params?.member_ids)) {
          const replaced = n.params.member_ids.map((id) => (id === targetId ? sourceId : id));
          n.params.member_ids = Array.from(new Set(replaced));
        }
      });

      const inMap = new Map(plan.incomingPlan.map((item) => [item.connection, item]));
      const outMap = new Map(plan.outgoingPlan.map((item) => [item.connection, item]));
      const nextConnections = [];
      const seenKeys = new Set();

      const pushUnique = (conn) => {
        const f = conn.from_node || conn.from;
        const t = conn.to_node || conn.to;
        if (!f || !t || f === t) return;
        const sig = `${f}|${conn.from_port || ''}|${t}|${conn.to_port || ''}`;
        if (seenKeys.has(sig)) return;
        seenKeys.add(sig);
        nextConnections.push(conn);
      };

      for (const conn of this.engine.connections) {
        const fromId = conn.from_node || conn.from;
        const toId = conn.to_node || conn.to;
        if (fromId !== targetId && toId !== targetId) {
          pushUnique(conn);
          continue;
        }
        // A 与 B 之间的内部边丢弃
        if (fromId === sourceId || toId === sourceId) continue;

        if (toId === targetId && inMap.has(conn)) {
          const item = inMap.get(conn);
          pushUnique(Object.assign({}, conn, {
            to: sourceId,
            to_node: sourceId,
            to_port: item.newToPort,
            data_type: item.dataType || conn.data_type,
          }));
        } else if (fromId === targetId && outMap.has(conn)) {
          const item = outMap.get(conn);
          pushUnique(Object.assign({}, conn, {
            from: sourceId,
            from_node: sourceId,
            from_port: item.newFromPort,
            data_type: item.dataType || conn.data_type,
          }));
        }
      }

      this.engine.connections = nextConnections;
      this.engine.selectSingleNode(sourceId);
      this.engine.recomputeAllSwimlaneBounds();
      this.engine.markDirty();
      this.engine.render();

      if (!this.engine.currentCanvasId) {
        this.closeReplaceDialogDom();
        return { ok: true, localOnly: true };
      }

      const token = this.createCommitToken();
      const saveRes = await this.engine.saveTopology();
      if (this.replaceDialogState === state) {
        this.closeReplaceDialogDom();
      }
      if (saveRes?.cancelled || !this.isCommitTokenActive(token)) {
        return { ok: false, cancelled: true, stale: true };
      }
      if (!saveRes?.ok) {
        this.restoreTopologySnapshot(snapshot);
        if (saveRes?.error === '正在保存中') {
          this.engine.showBanner('info', '当前有拓扑正在保存，本次操作未生效，请稍后重试。');
          return saveRes;
        }
        const kind = saveRes?.status === 409 ? 'conflict' : 'error';
        const baseMsg = saveRes?.message || '替换节点保存失败';
        this.engine.showBanner(
          kind,
          `${baseMsg}，已回滚本地拓扑。`,
          saveRes?.status === 409
            ? { actionLabel: '重新加载服务端版本', onAction: () => this.engine.loadAndRenderCanvas(this.engine.currentCanvasId, this.engine.currentCanvasMeta) }
            : {}
        );
        return saveRes;
      }

      this.engine.renderWires();
      return saveRes;
    }

    cancelAll() {
      this.gestureEpoch += 1;
      this.cancelSlash();
      this.clearReplaceHoverTarget();
      if (this.replaceDialogState) {
        if (!this.replaceDialogState.submitting) {
          this.cancelReplaceDialog();
        } else {
          this.closeReplaceDialogDom();
        }
      }
      this.suppressNextContextMenu = false;
    }
  }

  global.GWCanvasGestures = {
    GOLD_TRAIL_COLOR,
    segmentsIntersect,
    segmentIntersectsRect,
    polylineIntersectsRect,
    polylineLength,
    isDiagonalSlashTopLeftToBottomRight,
    sampleCubicBezier,
    polylineIntersectsBezier,
    getConnectionBezierPoints,
    canReplaceNode,
    attach(engine) {
      if (!engine) return null;
      return new CanvasGestureController(engine);
    },
  };
})(typeof window !== 'undefined' ? window : globalThis);
