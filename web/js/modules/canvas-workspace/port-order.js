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
/** 画布多图输入端口容量校验、徽标与拖拽排序弹层 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible } = registry.shared;
  class Mixin {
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
  }
  registry.portOrder = Mixin;
})(window);
