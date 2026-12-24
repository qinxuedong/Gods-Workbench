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
 * canvas-node-menu.js — Tab / 鼠标右键节点创建宽弹窗菜单（QIN-768）
 * 结构：顶部实时搜索 + 中部 Top 10 常用（本地频次持久化）+ 下部 5 大类全展开列表。
 * 遵循 GW-UI-FW-01（FloatingDismissal：显式关闭、Esc 关顶层、点击外部不穿透、焦点返还）。
 */

(function (global) {
  'use strict';

  const USAGE_STORAGE_KEY = 'gw_canvas_node_usage_v1';

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    }[ch]));
  }

  function readUsageMap() {
    try {
      const raw = global.localStorage?.getItem(USAGE_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeUsageMap(map) {
    try {
      global.localStorage?.setItem(USAGE_STORAGE_KEY, JSON.stringify(map || {}));
    } catch (_) {
      // 隐私模式或配额受限时静默降级
    }
  }

  function recordUsage(kind) {
    const key = String(kind || '').trim();
    if (!key) return {};
    const map = readUsageMap();
    map[key] = (Number(map[key]) || 0) + 1;
    writeUsageMap(map);
    return map;
  }

  function getTopNodes(catalog, limit = 10) {
    const nodes = Array.isArray(catalog?.nodes) ? catalog.nodes : [];
    const usage = readUsageMap();
    return nodes
      .map((item, idx) => ({ item, idx, count: Number(usage[item.kind]) || 0 }))
      .sort((a, b) => (b.count - a.count) || (a.idx - b.idx))
      .slice(0, limit)
      .map((entry) => ({ ...entry.item, usage_count: entry.count }));
  }

  function matchesQuery(item, q) {
    if (!q) return true;
    const needle = String(q).trim().toLowerCase();
    if (!needle) return true;
    const haystack = [
      item.label_zh,
      item.kind,
      item.category_label,
      item.category,
      item.description,
    ].join(' ').toLowerCase();
    return haystack.includes(needle);
  }

  class CanvasNodeMenuController {
    constructor() {
      this.backdropEl = null;
      this.panelEl = null;
      this.searchInputEl = null;
      this.bodyEl = null;
      this.isVisible = false;
      this.catalog = null;
      this.onSelect = null;
      this.triggerEl = null;
      this.sourceNode = null;
      this.query = '';
      this.floatingRegistered = false;
    }

    ensureDom() {
      if (this.backdropEl && this.backdropEl.isConnected) return;
      const backdrop = document.createElement('div');
      backdrop.id = 'gwCanvasNodeMenuBackdrop';
      backdrop.className = 'gw-canvas-node-menu-backdrop';
      backdrop.dataset.floatingSurface = 'canvas-node-menu';
      backdrop.hidden = true;

      backdrop.innerHTML = `
        <div class="gw-canvas-node-menu-panel" role="dialog" aria-modal="true" aria-label="创建画布节点" data-floating-content="true" tabindex="-1">
          <div class="gw-canvas-node-menu-header">
            <div class="gw-canvas-node-menu-search-wrap">
              <input type="search" class="gw-canvas-node-menu-search" data-node-menu-search="true" placeholder="搜索节点（支持中英文名或类型，回车创建首项）..." autocomplete="off" />
            </div>
            <span class="gw-canvas-node-menu-hint" data-node-menu-context="true"></span>
            <button type="button" class="gw-canvas-node-menu-close" data-node-menu-close="true" aria-label="关闭节点菜单">×</button>
          </div>
          <div class="gw-canvas-node-menu-body" data-node-menu-body="true"></div>
        </div>
      `;

      document.body.appendChild(backdrop);
      this.backdropEl = backdrop;
      this.panelEl = backdrop.querySelector('.gw-canvas-node-menu-panel');
      this.searchInputEl = backdrop.querySelector('[data-node-menu-search]');
      this.contextHintEl = backdrop.querySelector('[data-node-menu-context]');
      this.bodyEl = backdrop.querySelector('[data-node-menu-body]');

      // 点击遮罩外部关闭且不穿透底层元素（GW-UI-FW-01）
      backdrop.addEventListener('mousedown', (e) => {
        if (e.target === backdrop) {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      });

      backdrop.querySelector('[data-node-menu-close]')?.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      });

      this.searchInputEl?.addEventListener('input', () => {
        this.query = this.searchInputEl.value || '';
        this.renderList();
      });

      this.searchInputEl?.addEventListener('keydown', (e) => {
        if (e.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          const firstBtn = this.bodyEl?.querySelector('[data-node-kind]');
          if (firstBtn) {
            this.pickKind(firstBtn.dataset.nodeKind);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      });

      this.panelEl?.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.close();
        }
      });

      this.bodyEl?.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('[data-node-kind]');
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        this.pickKind(btn.dataset.nodeKind);
      });

      if (global.FloatingDismissal?.register && !this.floatingRegistered) {
        try {
          global.FloatingDismissal.register(backdrop, {
            kind: 'modal',
            content: '.gw-canvas-node-menu-panel',
            close: () => this.close(),
          });
          this.floatingRegistered = true;
        } catch (_) {}
      }
    }

    pickKind(kind) {
      if (!kind) return;
      recordUsage(kind);
      const cb = this.onSelect;
      this.close();
      if (typeof cb === 'function') cb(kind);
    }

    open(options = {}) {
      this.ensureDom();
      this.catalog = options.catalog || { categories: [], nodes: [] };
      this.onSelect = options.onSelect || null;
      this.sourceNode = options.sourceNode || null;
      this.triggerEl = options.triggerEl || document.activeElement || null;
      this.query = '';

      if (this.searchInputEl) this.searchInputEl.value = '';
      if (this.contextHintEl) {
        this.contextHintEl.textContent = this.sourceNode
          ? `将在「${this.sourceNode.title || this.sourceNode.entity_id}」右侧创建并自动连线`
          : '点击节点或回车立即创建';
      }

      this.renderList();
      this.backdropEl.hidden = false;
      this.isVisible = true;

      if (global.FloatingDismissal?.open) {
        try {
          global.FloatingDismissal.open(this.backdropEl, { trigger: this.triggerEl });
        } catch (_) {}
      }

      global.setTimeout(() => {
        try {
          this.searchInputEl?.focus();
        } catch (_) {}
      }, 0);
    }

    close() {
      if (!this.isVisible) return;
      this.isVisible = false;
      if (this.backdropEl) this.backdropEl.hidden = true;
      if (global.FloatingDismissal?.close) {
        try {
          global.FloatingDismissal.close(this.backdropEl, { silent: true });
        } catch (_) {}
      }
      const target = this.triggerEl;
      this.triggerEl = null;
      if (target && typeof target.focus === 'function' && target.isConnected) {
        try {
          target.focus();
        } catch (_) {}
      }
    }

    isOpen() {
      return Boolean(this.isVisible);
    }

    renderList() {
      if (!this.bodyEl) return;
      const nodes = Array.isArray(this.catalog?.nodes) ? this.catalog.nodes : [];
      const categories = Array.isArray(this.catalog?.categories) ? this.catalog.categories : [];
      const q = String(this.query || '').trim();

      if (!nodes.length) {
        this.bodyEl.innerHTML = '<div class="gw-canvas-node-menu-empty">节点目录尚未就绪，请稍后重试。</div>';
        return;
      }

      const topNodes = getTopNodes(this.catalog, 10).filter((item) => matchesQuery(item, q));
      const topHtml = topNodes.length
        ? `
          <section class="gw-canvas-node-menu-section" data-section="top10">
            <div class="gw-canvas-node-menu-section-title">Top 10 常用节点</div>
            <div class="gw-canvas-node-menu-top-grid">
              ${topNodes.map((item) => `
                <button type="button" class="gw-canvas-node-menu-chip" data-node-kind="${escapeHtml(item.kind)}" title="${escapeHtml(item.description || '')}">
                  <span class="gw-canvas-node-menu-chip-name">${escapeHtml(item.label_zh)}</span>
                  <span class="gw-canvas-node-menu-chip-meta">${item.usage_count > 0 ? `${item.usage_count}次` : escapeHtml(item.kind)}</span>
                </button>
              `).join('')}
            </div>
          </section>
        `
        : '';

      const catSections = categories.map((cat) => {
        const items = nodes.filter((n) => n.category === cat.category && matchesQuery(n, q));
        if (!items.length) return '';
        return `
          <div class="gw-canvas-node-menu-cat-group" data-category="${escapeHtml(cat.category)}">
            <div class="gw-canvas-node-menu-cat-title">${escapeHtml(cat.label)} (${items.length})</div>
            <div class="gw-canvas-node-menu-cat-list">
              ${items.map((item) => `
                <button type="button" class="gw-canvas-node-menu-item" data-node-kind="${escapeHtml(item.kind)}">
                  <span class="gw-canvas-node-menu-item-main">
                    <strong>${escapeHtml(item.label_zh)}</strong>
                    <code>${escapeHtml(item.kind)}</code>
                  </span>
                  <span class="gw-canvas-node-menu-item-desc">${escapeHtml(item.description || '')}</span>
                </button>
              `).join('')}
            </div>
          </div>
        `;
      }).filter(Boolean).join('');

      if (!topHtml && !catSections) {
        this.bodyEl.innerHTML = `<div class="gw-canvas-node-menu-empty">未找到匹配「${escapeHtml(q)}」的节点。</div>`;
        return;
      }

      this.bodyEl.innerHTML = `
        ${topHtml}
        <section class="gw-canvas-node-menu-section" data-section="categories">
          <div class="gw-canvas-node-menu-section-title">全部分类（5 大类）</div>
          <div class="gw-canvas-node-menu-categories-grid">${catSections}</div>
        </section>
      `;
    }
  }

  const singleton = new CanvasNodeMenuController();

  global.GWCanvasNodeMenu = Object.freeze({
    USAGE_STORAGE_KEY,
    readUsageMap,
    recordUsage,
    getTopNodes,
    open: (opts) => singleton.open(opts),
    close: () => singleton.close(),
    isOpen: () => singleton.isOpen(),
  });
})(window);
