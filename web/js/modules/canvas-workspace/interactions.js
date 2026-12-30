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
/** 画布选择、连线删除、编组解组、拖拽框选与键盘鼠标交互 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible } = registry.shared;
  class Mixin {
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
        // 端口圆点直拖落线（命中具体端口优先，落在卡片空白处按兼容端口兜底）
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

  }
  registry.interactions = Mixin;
})(window);
