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
/** 画布 Shift 多端口连线、端口圆点直拖与端口选择器 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible } = registry.shared;
  class Mixin {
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
      // 多端口放大选择器只属于 Shift 整卡拖线；端口圆点直拖已精确到具体端口，不得再弹出选择器拦住落点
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
    // 端口圆点直接拖线（输出→输入、输入→输出双向），保留 Shift 拖线
    // ------------------------------------------------------------------
    getPortWorldPoint(node, direction, portId) {
      // 修正：优先取真实端口圆点（.port-dot）中心换算到世界坐标，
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
    // 连线命中、选中与点击/按键删除
    // ------------------------------------------------------------------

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
    // 多图端口数量徽标、顺序弹层与上下拖动调序
    // ------------------------------------------------------------------
  }
  registry.wiring = Mixin;
})(window);
