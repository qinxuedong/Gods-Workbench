/**
 * QIN-623（Issue #757）：工作流页顶栏项目窄切换绑定回归。
 * 覆盖：AC1 箭头来回切换时地址栏、本地记忆、顶栏项目名一致；
 * AC2 项目不足两个时明确反馈、目录失败反馈、快速重复点击在途去重；
 * AC3 画布入口切换清除旧项目画布/版本参数防混用、既有校验语义保留、
 * 本地记忆定位；qin-612 AC3 绑定契约不被改写。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const root = new URL('../../', import.meta.url);
const controllerSource = readFileSync(new URL('web/js/controllers/workflow-controller.js', root), 'utf8');
const workflowHtml = readFileSync(new URL('web/pages/workflow.html', root), 'utf8');

const SECTION_START = '/* ==================== QIN-623';

// QIN-623 窄切换段位于 workflow-controller.js 文件末尾（尾 Append 保持既有行号
// 零位移，qin-631 原生 select 白名单基线不受本票影响），故取段首至文件尾。
function projectSection(source = controllerSource) {
  const start = source.indexOf(SECTION_START);
  assert.ok(start >= 0, '未能定位 QIN-623 窄切换段');
  return source.slice(start);
}

const PAGE = 'http://127.0.0.1/static/pages/workflow.html';
const PROJECTS = [
  { project_id: 'proj-a', name: '神谕之地' },
  { project_id: 'proj-b', name: '风暴门' },
  { project_id: 'proj-c', name: '灰烬岸' },
];

function setupHarness({ projects = PROJECTS, href = PAGE, storage = {}, fetchImpl } = {}) {
  const loc = new URL(href);
  const store = new Map(Object.entries(storage));
  const toasts = [];
  const badges = [];
  const titleEl = { textContent: '神谕之地 · 影视工坊流水线' };
  const context = {
    URL,
    URLSearchParams,
    fetch: fetchImpl || (() => Promise.resolve({ ok: true, json: async () => ({ projects }) })),
    localStorage: {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
    },
    window: {
      location: {
        get href() { return loc.toString(); },
        get search() { return loc.search; },
      },
      history: {
        replaceState(_state, _title, url) {
          const next = new URL(url);
          loc.protocol = next.protocol;
          loc.host = next.host;
          loc.pathname = next.pathname;
          loc.search = next.search;
          loc.hash = next.hash;
        },
      },
    },
    showToast: (message, isError) => toasts.push({ message, isError: Boolean(isError) }),
    wfGet: (id) => (id === 'workshopProjectTitle' ? titleEl : null),
    renderProjectContextBadge: () => badges.push(true),
  };
  runInNewContext(projectSection(), context);
  return { context, toasts, badges, titleEl, store, loc };
}

const next = (h) => h.context.window.WorkbenchWorkshop.nextProject();
const prev = (h) => h.context.window.WorkbenchWorkshop.prevProject();

test('QIN-623 AC1：直接打开无参数，箭头进入目录后来回切换，两端项目 ID、标题与项目名一致', async () => {
  const h = setupHarness();
  await next(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-a', '无记忆时首个箭头确定性进入目录首项');
  assert.equal(h.store.get('workspace_project_id'), 'proj-a');
  await next(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-b');
  assert.equal(h.store.get('workspace_project_id'), 'proj-b');
  assert.equal(h.store.get('workspace_project_name'), '风暴门');
  assert.equal(h.titleEl.textContent, '风暴门 · 影视工坊流水线', '顶栏项目名随切换更新');
  await prev(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-a', '回切地址栏一致');
  assert.equal(h.store.get('workspace_project_id'), 'proj-a');
  assert.equal(h.store.get('workspace_project_name'), '神谕之地');
  assert.equal(h.titleEl.textContent, '神谕之地 · 影视工坊流水线');
  assert.deepEqual(h.toasts, [], '成功路径无提示');
  assert.ok(h.badges.length >= 3, '每次切换重渲染项目上下文徽标');
});

test('QIN-623 AC1：地址栏携带当前项目时按目录顺序切换', async () => {
  const h = setupHarness({ href: `${PAGE}?project_id=proj-b` });
  await next(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-c');
  await prev(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-b');
});

test('QIN-623 AC1：目录条目兼容 project_id/id 与 name/project_name 形态，归档条目剔除', async () => {
  const projects = [
    { id: 'proj-x', project_name: '灰港' },
    { project_id: 'proj-y', name: ' Archived', archived_at: '2026-12-01T00:00:00Z' },
    { project_id: 'proj-z', deleted_at: '2026-12-01T00:00:00Z' },
    { id: 'proj-w' },
  ];
  const h = setupHarness({ projects, href: `${PAGE}?project_id=proj-x` });
  await next(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-w', '归档/删除条目不参与切换');
  assert.equal(h.titleEl.textContent, 'proj-w · 影视工坊流水线', '名称缺失时以 ID 兜底');
  assert.equal(h.store.get('workspace_project_name'), undefined, '无名称不写记忆名');
});

test('QIN-623 AC2：项目不足两个时给出明确反馈且不改页面状态', async () => {
  const single = setupHarness({ projects: [{ project_id: 'only', name: '唯一' }], href: `${PAGE}?project_id=only` });
  await next(single);
  await prev(single);
  assert.equal(single.toasts.length, 2);
  assert.match(single.toasts[0].message, /仅有 1 个可切换项目/);
  assert.equal(single.toasts[0].isError, true, '反馈为可见提示');
  assert.equal(single.loc.searchParams.get('project_id'), 'only');
  assert.equal(single.titleEl.textContent, '神谕之地 · 影视工坊流水线');
  assert.equal(single.badges.length, 0);

  const empty = setupHarness({ projects: [] });
  await next(empty);
  assert.match(empty.toasts[0].message, /暂无可切换项目/);
});

test('QIN-623 AC2：项目目录读取失败给出刷新重试反馈', async () => {
  const failed = setupHarness({ href: `${PAGE}?project_id=proj-a`, fetchImpl: async () => ({ ok: false, status: 503 }) });
  await next(failed);
  assert.equal(failed.toasts.length, 1);
  assert.match(failed.toasts[0].message, /项目目录读取失败/);
  assert.equal(failed.toasts[0].isError, true);
  assert.equal(failed.loc.searchParams.get('project_id'), 'proj-a', '失败不改选择');

  const thrown = setupHarness({ fetchImpl: async () => { throw new Error('network down'); } });
  await next(thrown);
  assert.match(thrown.toasts[0].message, /项目目录读取失败/);
});

test('QIN-623 AC2：快速重复点击在途去重，不乱序写回', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  const h = setupHarness({
    href: `${PAGE}?project_id=proj-a`,
    fetchImpl: async () => {
      calls += 1;
      await gate;
      return { ok: true, json: async () => ({ projects: PROJECTS }) };
    },
  });
  const first = next(h);
  const second = next(h); // 在途期间再次点击：直接丢弃
  release();
  await Promise.all([first, second]);
  assert.equal(calls, 1, '在途请求不重发');
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-b', '只应用一次切换，不跳到 proj-c');
});

test('QIN-623 AC3：画布入口切换项目时清除旧画布与版本参数，防止上下文混用', async () => {
  const h = setupHarness({ href: `${PAGE}?project_id=proj-a&canvas_id=canv-1&canvas_version=3&project_version=2` });
  await next(h);
  assert.equal(h.loc.searchParams.get('project_id'), 'proj-b');
  assert.equal(h.loc.searchParams.get('canvas_id'), null, '画布归属原项目，切换后不得残留');
  assert.equal(h.loc.searchParams.get('canvas_version'), null);
  assert.equal(h.loc.searchParams.get('project_version'), null);
});

test('QIN-623 AC3：requireProjectContext 既有校验语义保留（无 project_id 的画布仍报错）', () => {
  const start = controllerSource.indexOf('function requireProjectContext');
  assert.ok(start >= 0);
  const slice = controllerSource.slice(start, start + 900);
  assert.match(slice, /PROJECT_CONTEXT_REQUIRED/, '画布上下文校验函数未被本票改写');
  assert.match(controllerSource, /function settleWorkflowProjectContext\(\)/, '项目上下文校验函数仍存在');
});

test('QIN-623 AC3：本地记忆项目参与定位；记忆失效时确定性进入目录', async () => {
  const remembered = setupHarness({ storage: { workspace_project_id: 'proj-a' } });
  await next(remembered);
  assert.equal(remembered.loc.searchParams.get('project_id'), 'proj-b');

  const stale = setupHarness({ storage: { workspace_project_id: 'proj-gone' } });
  await next(stale);
  assert.equal(stale.loc.searchParams.get('project_id'), 'proj-a', '失效记忆不阻塞切换');
  await prev(stale);
  assert.equal(stale.loc.searchParams.get('project_id'), 'proj-c');
});

test('QIN-623 契约：workflow.html 顶栏箭头绑定未被改写且本页装载 workflow-controller（qin-612 AC3）', () => {
  assert.match(workflowHtml, /onclick="WorkbenchWorkshop\.prevProject\(\)"/, '左箭头绑定维持现状');
  assert.match(workflowHtml, /onclick="WorkbenchWorkshop\.nextProject\(\)"/, '右箭头绑定维持现状');
  assert.match(workflowHtml, /js\/controllers\/workflow-controller\.js/, '本页装载工作流控制器');
  assert.match(
    controllerSource,
    /window\.WorkbenchWorkshop = Object\.freeze\(\{[\s\S]*?prevProject[\s\S]*?nextProject/,
    '控制器提供页面级窄命名空间承接既有绑定',
  );
});