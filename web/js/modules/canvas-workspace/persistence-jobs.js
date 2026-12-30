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
/** 画布 CAS 拓扑保存、202 持久任务轮询、门禁恢复与导出 */
(function (global) {
  'use strict';
  const gw = (global.GW = global.GW || {});
  const registry = (gw._canvasWorkspaceModules = gw._canvasWorkspaceModules || {});
  const { PORT_COLORS, SPINDLE_STEPS, DEFAULT_NODE_WIDTH, DEFAULT_NODE_HEIGHT, MIN_ZOOM, MAX_ZOOM, TERMINAL_JOB_STATES, escapeHtml, isTextInputElement, isInteractiveControlElement, normalizeMaxConnections, escapeSelector, portsCompatible } = registry.shared;
  class Mixin {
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
  registry.persistenceJobs = Mixin;
})(window);
