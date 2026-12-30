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
 */

/**
 * QIN-765 全站统一场景上下文总线（WorkbenchContextProvider）。
 *
 * - 单一真源：控制台 / 项目中心 / 制片页 / 资产库 / 画布 / 设置页控制器通过
 *   `register(pageKey, readFn, options)` 注册读取器；Omnibar、全局智能体抽屉与未来
 *   `space-hotbox.js` 统一调用 `getSnapshot()`，不重复抓取 DOM 或各自维护上下文。
 * - 固定输出 8 字段：
 *   `{ page, projectId, episodeId, stage, selectedAssetIds, selectedNodeIds, activeTaskIds, filters }`
 * - 跨页 SPA 路由切换（`gw:route-loaded` / `popstate`）时按当前 location 校验提供器
 *   归属页面与视图，失配自动回落内置默认路由解析器，避免旧页提供器残留脏快照。
 * - 资产库内嵌 iframe（asset-manager.js）通过同源 postMessage 桥接选中项与筛选。
 */
(function contextProvider(global, document) {
  'use strict';

  const SNAPSHOT_KEYS = Object.freeze([
    'page',
    'projectId',
    'episodeId',
    'stage',
    'selectedAssetIds',
    'selectedNodeIds',
    'activeTaskIds',
    'filters',
  ]);

  const PAGE_LABELS = Object.freeze({
    index: '控制台',
    projects: '项目中心',
    production: '制片页',
    assets: '资产库',
    storyboard: '画布/分镜',
    workflow: '工作流',
    settings: '设置页',
    agents: '智能体神经中枢',
    collab: '协作与任务',
    workshop: '影视工坊',
  });

  const PAGE_KEY_BY_FILE = Object.freeze({
    'index.html': 'index',
    'projects.html': 'projects',
    'production.html': 'production',
    'assets.html': 'assets',
    'asset-manager.html': 'assets',
    'storyboard.html': 'storyboard',
    'workflow.html': 'workflow',
    'settings.html': 'settings',
    'agents.html': 'agents',
    'collab.html': 'collab',
    'workshop.html': 'workshop',
  });

  const ASSET_CONTEXT_MESSAGE = 'gw:asset-context';
  const ASSET_CONTEXT_REQUEST = 'gw:asset-context-request';
  const ASSET_BRIDGE_THROTTLE_MS = 300;

  const providers = new Map();
  let registrationSeq = 0;
  let assetBridgeCache = null;
  let lastAssetRequestAt = 0;

  function currentPathname() {
    const raw = String(global.location?.pathname || '');
    const name = raw.split('/').filter(Boolean).pop() || 'index.html';
    return name.toLowerCase();
  }

  function pageKeyFromLocation() {
    return PAGE_KEY_BY_FILE[currentPathname()] || 'index';
  }

  function currentView() {
    try {
      return String(new URLSearchParams(global.location?.search || '').get('view') || '').trim();
    } catch (_) {
      return '';
    }
  }

  function currentRouteKey() {
    const rawPath = String(global.location?.pathname || '');
    return `${rawPath}|${currentView()}`;
  }

  function toId(value) {
    if (value === null || value === undefined) return null;
    const text = String(value).trim();
    return text || null;
  }

  function toIdList(value) {
    let source = [];
    if (Array.isArray(value)) source = value;
    else if (value && typeof value.forEach === 'function' && typeof value.size === 'number') source = [...value];
    const seen = new Set();
    const list = [];
    source.forEach(item => {
      const id = toId(item);
      if (!id || seen.has(id)) return;
      seen.add(id);
      list.push(id);
    });
    return list;
  }

  function toPlainFilters(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const result = {};
    Object.keys(value).forEach(key => {
      const item = value[key];
      if (item === undefined) return;
      if (item === null || typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean') {
        result[key] = item;
      } else if (Array.isArray(item)) {
        result[key] = item.map(entry => String(entry));
      } else {
        result[key] = String(item);
      }
    });
    return result;
  }

  function normalizeSnapshot(raw, fallback) {
    const source = raw && typeof raw === 'object' ? raw : {};
    const base = fallback && typeof fallback === 'object' ? fallback : {};
    return {
      page: String(source.page || base.page || PAGE_LABELS.index),
      projectId: toId(source.projectId !== undefined ? source.projectId : base.projectId),
      episodeId: toId(source.episodeId !== undefined ? source.episodeId : base.episodeId),
      stage: toId(source.stage !== undefined ? source.stage : base.stage),
      selectedAssetIds: toIdList(source.selectedAssetIds !== undefined ? source.selectedAssetIds : base.selectedAssetIds),
      selectedNodeIds: toIdList(source.selectedNodeIds !== undefined ? source.selectedNodeIds : base.selectedNodeIds),
      activeTaskIds: toIdList(source.activeTaskIds !== undefined ? source.activeTaskIds : base.activeTaskIds),
      filters: { ...toPlainFilters(base.filters), ...toPlainFilters(source.filters) },
    };
  }

  function readQueryParams() {
    try {
      return new URLSearchParams(global.location?.search || '');
    } catch (_) {
      return new URLSearchParams();
    }
  }

  function requestAssetBridgeSnapshot(force = false) {
    const now = Date.now();
    if (!force && now - lastAssetRequestAt < ASSET_BRIDGE_THROTTLE_MS) return;
    lastAssetRequestAt = now;
    try {
      const frame = document.querySelector('#assetVaultFrame');
      const target = frame?.contentWindow;
      if (!target || typeof target.postMessage !== 'function') return;
      target.postMessage({ type: ASSET_CONTEXT_REQUEST }, global.location?.origin || '*');
    } catch (_) {}
  }

  function defaultSnapshotForCurrentRoute() {
    const pageKey = pageKeyFromLocation();
    const params = readQueryParams();
    const filters = {};
    ['view', 'section', 'filter', 'layout', 'tab'].forEach(key => {
      const value = params.get(key);
      if (value) filters[key] = value;
    });
    const snapshot = normalizeSnapshot({
      page: PAGE_LABELS[pageKey] || PAGE_LABELS.index,
      projectId: params.get('project_id') || params.get('project') || null,
      episodeId: params.get('episode_id') || params.get('episode') || null,
      stage: params.get('stage') || null,
      filters,
    });
    if (pageKey === 'assets') {
      if (assetBridgeCache) {
        snapshot.projectId = toId(assetBridgeCache.projectId ?? snapshot.projectId);
        snapshot.selectedAssetIds = toIdList(assetBridgeCache.selectedAssetIds);
        snapshot.filters = { ...snapshot.filters, ...toPlainFilters(assetBridgeCache.filters) };
      }
      // QIN-765 R1：即使已有缓存也必须发起节流拉取。资产库 iframe 内切 tab / 改筛选 /
      // 勾选素材时桥接会主动推送，但推送可能丢失或页面刚恢复；requestAssetBridgeSnapshot
      // 自带 300ms 节流，不会形成消息风暴，却能让抽屉打开瞬间拿到最新快照。
      requestAssetBridgeSnapshot();
    }
    return snapshot;
  }

  function register(pageKey, read, options = {}) {
    const key = String(pageKey || '').trim();
    if (!key || typeof read !== 'function') return () => {};
    const entry = {
      pageKey: key,
      read,
      view: options && options.view ? String(options.view).trim() : null,
      routeKey: options && options.routeKey ? String(options.routeKey) : null,
      seq: ++registrationSeq,
    };
    providers.set(key, entry);
    return () => {
      if (providers.get(key) === entry) providers.delete(key);
    };
  }

  function drainQueue() {
    const gwQueue = Array.isArray(global.GW?.internal?.__gwContextProviderQueue) ? global.GW.internal.__gwContextProviderQueue : [];
    const legacyQueue = Array.isArray(global.__gwContextProviderQueue) && global.__gwContextProviderQueue !== gwQueue ? global.__gwContextProviderQueue : [];
    const queue = gwQueue.concat(legacyQueue);
    if (!queue.length) return;
    if (global.GW?.internal) global.GW.internal.__gwContextProviderQueue = [];
    global.__gwContextProviderQueue = [];
    queue.forEach(entry => {
      if (!Array.isArray(entry)) return;
      register(entry[0], entry[1], entry[2] || {});
    });
  }

  function providerForCurrentRoute() {
    const pageKey = pageKeyFromLocation();
    const entry = providers.get(pageKey);
    if (!entry) return null;
    if (entry.routeKey && entry.routeKey !== currentRouteKey()) return null;
    if (entry.view && currentView() !== entry.view) return null;
    return entry;
  }

  function getSnapshot() {
    drainQueue();
    const fallback = defaultSnapshotForCurrentRoute();
    const entry = providerForCurrentRoute();
    if (entry) {
      try {
        const value = entry.read();
        if (value && typeof value === 'object') {
          return normalizeSnapshot(value, fallback);
        }
      } catch (_) {
        // 单个页面读取器失败不得拖垮宿主，回落默认路由解析结果。
      }
    }
    return fallback;
  }

  function handleMessage(event) {
    const data = event?.data;
    if (!data || data.type !== ASSET_CONTEXT_MESSAGE) return;
    try {
      const origin = String(event.origin || '');
      const selfOrigin = String(global.location?.origin || '');
      if (!origin || !selfOrigin || origin !== selfOrigin) return;
      // QIN-765 R1：除 origin 外再校验消息源必须是资产库 iframe 本身，
      // 防止同源其他窗口/脚本伪造上下文快照污染单一真源。
      const frame = document.querySelector('#assetVaultFrame');
      const frameWindow = frame?.contentWindow;
      if (frameWindow && event.source !== frameWindow) return;
    } catch (_) {
      return;
    }
    const raw = data.snapshot && typeof data.snapshot === 'object' ? data.snapshot : {};
    assetBridgeCache = {
      projectId: toId(raw.projectId),
      selectedAssetIds: toIdList(raw.selectedAssetIds),
      filters: toPlainFilters(raw.filters),
      updatedAt: Date.now(),
    };
    try {
      const detail = getSnapshot();
      if (typeof global.CustomEvent === 'function') {
        global.dispatchEvent(new global.CustomEvent('gw:context-updated', { detail }));
      } else if (typeof global.dispatchEvent === 'function') {
        global.dispatchEvent({ type: 'gw:context-updated', detail });
      }
    } catch (_) {}
  }

  const api = Object.freeze({
    SNAPSHOT_KEYS,
    PAGE_LABELS,
    ASSET_CONTEXT_MESSAGE,
    ASSET_CONTEXT_REQUEST,
    register,
    getSnapshot,
    getDefaultSnapshot: defaultSnapshotForCurrentRoute,
    currentPageKey: pageKeyFromLocation,
    reset() {
      providers.clear();
      registrationSeq = 0;
      assetBridgeCache = null;
      lastAssetRequestAt = 0;
      global.__gwContextProviderQueue = [];
    },
  });

  global.GWContextProvider = api;
  global.addEventListener('message', handleMessage);
  drainQueue();

  try {
    if (typeof global.CustomEvent === 'function') {
      global.dispatchEvent(new global.CustomEvent('gw:context-provider-ready'));
    } else if (typeof global.dispatchEvent === 'function') {
      global.dispatchEvent({ type: 'gw:context-provider-ready' });
    }
  } catch (_) {}
})(window, document);
