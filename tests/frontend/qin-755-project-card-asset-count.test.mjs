/**
 * QIN-755 项目中心卡片「资产规模」单项目真实渲染与异步健壮性测试。
 *
 * 真实加载产品脚本 web/js/controllers/projects-controller.js，验证：
 * 1. AC2：多项目卡片按各自 project_id 渲染真实 asset_count（如 0 项、12 项、3 项），
 *    title 为「本项目已关联资产数」，绝不再请求 /api/asset-registry/assets?limit=1 广播全库总数；
 * 2. AC2 + 异步失败：缺失 asset_count 或列表 503/网络失败时诚实降级（未接入/暂不可用 + data-gw-degradation），
 *    不伪造 0 或全库总数；
 * 3. 异步慢请求（300ms / 2000ms 口径）：加载中清除旧卡片上的历史数字，返回后按新项目准确渲染；
 * 4. 异步取消与乱序：连续快速切换/刷新时中止旧请求，且旧代际慢响应晚到时不得覆盖新代际卡片计数。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const source = [
  '../../web/js/modules/projects/shared.js',
  '../../web/js/modules/projects/render.js',
  '../../web/js/modules/projects/create-modal.js',
  '../../web/js/modules/projects/actions.js',
  '../../web/js/modules/projects/global-trash.js',
  '../../web/js/modules/projects/archive-io.js',
  '../../web/js/controllers/projects-controller.js',
].map(rel => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');

function parseAssetScaleNodes(html) {
  const nodes = [];
  const tagRe = /<span\b([^>]*\bdata-gw-asset-scale\b[^>]*)>([\s\S]*?)<\/span>/g;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    const rawAttrs = match[1];
    const attrs = new Map();
    const attrRe = /([a-zA-Z0-9_-]+)(?:="([^"]*)")?/g;
    let am;
    while ((am = attrRe.exec(rawAttrs)) !== null) {
      attrs.set(am[1], am[2] ?? '');
    }
    nodes.push({
      textContent: match[2],
      className: attrs.get('class') || '',
      title: attrs.get('title') || '',
      getAttribute(name) {
        if (name === 'class') return this.className;
        if (name === 'title') return this.title;
        return attrs.has(name) ? attrs.get(name) : null;
      },
      setAttribute(name, val) {
        if (name === 'class') this.className = String(val);
        else if (name === 'title') this.title = String(val);
        attrs.set(name, String(val));
      },
      removeAttribute(name) {
        attrs.delete(name);
      }
    });
  }
  return nodes;
}

function createHarness(fetchHandler) {
  const elements = {};
  let parsedScaleNodes = [];

  const getEl = id => {
    if (!elements[id]) {
      let _innerHTML = '';
      elements[id] = {
        id,
        value: '',
        textContent: '',
        style: {},
        classList: { add() {}, remove() {}, toggle() {} },
        setAttribute() {},
        getAttribute: () => null,
        appendChild() {},
        remove() {},
        get innerHTML() {
          return _innerHTML;
        },
        set innerHTML(val) {
          _innerHTML = String(val ?? '');
          if (id === 'projectsCardsStream') {
            parsedScaleNodes = parseAssetScaleNodes(_innerHTML);
          }
        }
      };
    }
    return elements[id];
  };

  // 预先创建容器，让 init() 正常识别页面存在
  getEl('projectsCardsStream');

  const fetchCalls = [];
  const location = { href: 'http://127.0.0.1:2077/static/pages/projects.html', search: '' };
  const context = createContext({
    AbortController: globalThis.AbortController,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    location,
    requestAnimationFrame: fn => fn(),
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: id => globalThis.clearTimeout(id),
    window: {
      location,
      history: { replaceState() {} },
      addEventListener() {},
      requestAnimationFrame: fn => fn(),
      setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
      lucide: { createIcons() {} },
      URLSearchParams: globalThis.URLSearchParams
    },
    document: {
      readyState: 'loading',
      addEventListener() {},
      getElementById: getEl,
      querySelector: () => null,
      querySelectorAll(selector) {
        if (selector === '[data-gw-asset-scale]') return parsedScaleNodes;
        return [];
      },
      body: { appendChild() {} },
      createElement: tag => ({
        tagName: tag.toUpperCase(),
        className: '',
        style: {},
        innerHTML: '',
        classList: { add() {}, remove() {} },
        remove() {}
      })
    },
    HardwareDeck: { openModal() {}, closeModal() {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    console: { log() {}, warn() {}, error() {} },
    fetch: async (url, init) => {
      fetchCalls.push({ url: String(url), signal: init?.signal || null });
      return fetchHandler(String(url), init);
    }
  });

  context.window.window = context.window;
  context.window.document = context.document;
  context.window.HardwareDeck = context.HardwareDeck;

  runInContext(source, context);
  const ctrl = context.window.WorkbenchProjects;

  return {
    ctrl,
    getEl,
    fetchCalls,
    getScaleNodes: () => parsedScaleNodes
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

test('AC2: 多项目卡片按各自 project_id 渲染真实 asset_count，且不请求全库资产总数', async () => {
  const { ctrl, fetchCalls, getScaleNodes } = createHarness(async url => {
    if (url.startsWith('/api/asset-registry/projects')) {
      return jsonResponse({
        projects: [
          { project_id: 'prj-empty', name: '玄胤测试', project_type: 'series', stage: 'planning', progress: 0, scenes: 0, shots: 0, version: 1, asset_count: 0 },
          { project_id: 'prj-alpha', name: '项目甲', project_type: 'film', stage: 'production', progress: 60, scenes: 4, shots: 18, version: 2, asset_count: 12 },
          { project_id: 'prj-beta', name: '项目乙', project_type: 'other', stage: 'review', progress: 90, scenes: 2, shots: 6, version: 3, asset_count: 3 }
        ]
      });
    }
    throw new Error(`不应请求范围外接口: ${url}`);
  });

  await ctrl.load();

  const nodes = getScaleNodes();
  assert.equal(nodes.length, 3);
  const byPid = Object.fromEntries(nodes.map(n => [n.getAttribute('data-project-id'), n]));

  assert.equal(byPid['prj-empty'].textContent, '0 项');
  assert.equal(byPid['prj-alpha'].textContent, '12 项');
  assert.equal(byPid['prj-beta'].textContent, '3 项');

  for (const pid of ['prj-empty', 'prj-alpha', 'prj-beta']) {
    assert.equal(byPid[pid].title, '本项目已关联资产数');
    assert.equal(byPid[pid].getAttribute('data-gw-degradation'), null);
  }

  // 严禁再发 /api/asset-registry/assets?limit=1 广播全库总数
  assert.equal(
    fetchCalls.some(c => c.url.includes('/api/asset-registry/assets')),
    false,
    '不应再请求全库 /api/asset-registry/assets'
  );
});

test('AC2 & 异步失败: 缺失计数与 503/网络错误均诚实降级，绝不伪造 0 或全库总数', async () => {
  // 场景 1：单项目对象缺失 asset_count（null / undefined）
  const h1 = createHarness(async () =>
    jsonResponse({
      projects: [
        { project_id: 'prj-missing', name: '缺计数项目', project_type: 'series', stage: 'planning', progress: 0, version: 1 },
        { project_id: 'prj-503', name: '统计不可用项目', project_type: 'series', stage: 'planning', progress: 0, version: 1, asset_count: null, asset_count_degradation: 'service_unavailable' }
      ]
    })
  );
  await h1.ctrl.load();
  const nodes = h1.getScaleNodes();
  const byPid = Object.fromEntries(nodes.map(n => [n.getAttribute('data-project-id'), n]));

  assert.equal(byPid['prj-missing'].textContent, '未接入');
  assert.equal(byPid['prj-missing'].getAttribute('data-gw-degradation'), 'not_integrated');
  assert.equal(byPid['prj-503'].textContent, '暂不可用');
  assert.equal(byPid['prj-503'].getAttribute('data-gw-degradation'), 'service_unavailable');

  // 场景 2：项目列表返回 503
  const h2 = createHarness(async () => jsonResponse({ detail: 'service unavailable' }, 503));
  await h2.ctrl.load();
  assert.equal(h2.getScaleNodes().length, 0);
  assert.match(h2.getEl('projectsCardsStream').innerHTML, /data-gw-degradation="service_unavailable"/);

  // 场景 3：网络异常
  const h3 = createHarness(async () => {
    throw new TypeError('Failed to fetch');
  });
  await h3.ctrl.load();
  assert.equal(h3.getScaleNodes().length, 0);
  assert.match(h3.getEl('projectsCardsStream').innerHTML, /data-gw-degradation="service_unavailable"/);
});

test('异步慢请求 + 取消 + 乱序: 加载中不误显旧数字，旧代际晚到不得覆盖新代际计数', async () => {
  const pending = [];
  const { ctrl, fetchCalls, getScaleNodes } = createHarness(url => {
    if (url.includes('archived=false') && pending.length === 0) {
      return Promise.resolve(
        jsonResponse({
          projects: [
            { project_id: 'prj-old', name: '旧项目', project_type: 'series', stage: 'planning', progress: 10, version: 1, asset_count: 99 }
          ]
        })
      );
    }
    return new Promise((resolve, reject) => {
      pending.push({ url, resolve, reject });
    });
  });

  // 先加载一次建立旧卡片（99 项）
  await ctrl.load();
  assert.equal(getScaleNodes()[0].textContent, '99 项');
  fetchCalls.length = 0;
  pending.length = 0;

  // 发起第 1 次慢加载（模拟 2000ms 延迟，切到 archived）
  const slowLoad = ctrl.filterScope('archived');
  // 加载中旧卡片不得继续显示 99 项
  assert.notEqual(getScaleNodes()[0].textContent, '99 项');
  assert.equal(getScaleNodes()[0].textContent, '…');

  const firstSignal = fetchCalls.find(c => c.url.includes('archived=true'))?.signal;
  assert.ok(firstSignal, 'load() 应传递 AbortSignal');

  // 快速切到 trash（模拟 300ms 快响应先返回）
  const fastLoad = ctrl.filterScope('trash');
  assert.equal(firstSignal.aborted, true, '切换筛选时应取消上一代未完成请求');

  const slowReq = pending.find(p => p.url.includes('archived=true'));
  const fastReq = pending.find(p => p.url.includes('deleted=true'));
  assert.ok(slowReq && fastReq);

  // 快请求先返回（trash 项目 4 项）
  fastReq.resolve(
    jsonResponse({
      projects: [
        { project_id: 'prj-trash', name: '回收站项目', project_type: 'film', stage: 'review', progress: 50, version: 1, asset_count: 4 }
      ]
    })
  );
  await fastLoad;
  assert.equal(getScaleNodes().length, 1);
  assert.equal(getScaleNodes()[0].getAttribute('data-project-id'), 'prj-trash');
  assert.equal(getScaleNodes()[0].textContent, '4 项');

  // 慢请求后返回（乱序晚到：archived 项目 77 项），必须被丢弃
  slowReq.resolve(
    jsonResponse({
      projects: [
        { project_id: 'prj-archived', name: '归档旧响应', project_type: 'film', stage: 'review', progress: 50, version: 1, asset_count: 77 }
      ]
    })
  );
  await slowLoad;

  assert.equal(getScaleNodes().length, 1);
  assert.equal(getScaleNodes()[0].getAttribute('data-project-id'), 'prj-trash');
  assert.equal(getScaleNodes()[0].textContent, '4 项');
});
