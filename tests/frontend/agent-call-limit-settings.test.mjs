// [QIN-747] 智能体单任务模型调用上限：设置页配置项与智能体页就绪闭环（真实加载产品脚本 + DOM 宿主）
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installHost, wait } from './asset-view-harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SETTINGS_HTML = path.join(ROOT, 'web/pages/settings.html');
const AGENTS_HTML = path.join(ROOT, 'web/pages/agents.html');
const SETTINGS_JS = path.join(ROOT, 'web/js/controllers/settings-controller.js');
const AGENT_TASKS_JS = path.join(ROOT, 'web/js/controllers/agent-tasks-controller.js');

let scriptSeq = 0;
const tempDirs = [];
test.after(() => {
  for (const dir of tempDirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true }); } catch (_) { /* Windows 句柄释放延迟 */ }
  }
});

async function importFreshScript(sourcePath) {
  const dir = mkdtempSync(path.join(tmpdir(), 'gw-qin747-'));
  tempDirs.push(dir);
  const file = path.join(dir, `product-script-${++scriptSeq}.mjs`);
  writeFileSync(file, readFileSync(sourcePath, 'utf8'), 'utf8');
  await import(pathToFileURL(file).href);
}

function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: name => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
    json: async () => data,
    text: async () => JSON.stringify(data),
  };
}

function readBody(html) {
  const match = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const body = match ? match[1] : html;
  return body.replace(/<script[\s\S]*?<\/script>/gi, '');
}

function patchDocumentGetElementById(document) {
  const orig = document.getElementById.bind(document);
  document.getElementById = id => {
    const key = String(id);
    const inTree = document.querySelector(`[id="${key}"]`);
    return inTree || orig(key);
  };
}

function makeSnapshot({
  revision = 1,
  value = 30,
  saved = false,
  effective = { value: 30, source: 'default' },
  env = { active: false, valid: false, value: null },
} = {}) {
  return {
    revision,
    max_model_calls_per_run: value,
    saved,
    default_max_model_calls_per_run: 30,
    min: 1,
    max: 500,
    updated_at: null,
    effective,
    env_override: env,
  };
}

function makeAgentConfig({
  ready = true,
  reason = null,
  limit = 30,
  source = 'default',
  providerReady = true,
} = {}) {
  return {
    ready,
    configured: ready,
    reason,
    default_provider_id: providerReady ? 'fake-provider' : null,
    providers: providerReady ? [{ provider_id: 'fake-provider', models: ['fake-model'] }] : [],
    profiles: providerReady
      ? [{
          config_snapshot_id: 'cfg:test-profile',
          version: 'cfg:test-profile',
          provider_id: 'fake-provider',
          model: 'fake-model',
          mode: 'approval',
        }]
      : [],
    capabilities: {
      modes: ['automatic', 'approval'],
      typed_messages: true,
      durable_status: true,
      manual_review: true,
      revision_limit: 8,
      rollback_limit: 3,
      max_model_calls_per_run: limit,
      model_call_limit_source: source,
      cost_state: 'unknown',
    },
  };
}

async function bootSettings({ fetchImpl, theme = 'dark' } = {}) {
  const requests = [];
  const host = installHost({
    embedded: false,
    theme,
    fetchImpl: async (url, init) => {
      const method = String(init?.method || 'GET').toUpperCase();
      let body = null;
      if (init?.body) {
        try { body = JSON.parse(String(init.body)); } catch (_) { body = String(init.body); }
      }
      const entry = { url: String(url), method, body };
      requests.push(entry);
      if (fetchImpl) return fetchImpl(entry, init);
      if (String(url).includes('/static/prompt-registry/manifest.json')) {
        return jsonResponse({ sources: [] });
      }
      if (String(url).includes('/api/settings/agent-call-limit')) {
        return jsonResponse(makeSnapshot());
      }
      if (String(url).includes('/api/agent/config')) {
        return jsonResponse(makeAgentConfig());
      }
      return jsonResponse({});
    },
  });
  globalThis.history = { replaceState() {} };
  globalThis.location.search = '?section=general';
  globalThis.location.pathname = '/static/pages/settings.html';
  globalThis.location.href = 'http://127.0.0.1:2077/static/pages/settings.html?section=general';
  globalThis.location.hash = '';
  globalThis.Workspace = {
    api: async () => ({}),
    escapeHtml: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char])),
    navigate() {},
  };
  host.document.body.innerHTML = readBody(readFileSync(SETTINGS_HTML, 'utf8'));
  patchDocumentGetElementById(host.document);
  await importFreshScript(SETTINGS_JS);
  await wait(30);
  return { host, document: host.document, requests };
}

async function bootAgents({ fetchImpl, theme = 'dark' } = {}) {
  const requests = [];
  const host = installHost({
    embedded: false,
    theme,
    fetchImpl: async (url, init) => {
      const method = String(init?.method || 'GET').toUpperCase();
      const entry = { url: String(url), method };
      requests.push(entry);
      if (fetchImpl) return fetchImpl(entry, init);
      if (String(url).includes('/api/asset-registry/projects')) {
        return jsonResponse({ projects: [{ project_id: 'prj_1', name: '测试项目' }] });
      }
      if (String(url).includes('/api/agent/config')) {
        return jsonResponse(makeAgentConfig());
      }
      return jsonResponse({});
    },
  });
  globalThis.history = { replaceState() {} };
  globalThis.location.search = '';
  globalThis.location.pathname = '/static/pages/agents.html';
  globalThis.location.href = 'http://127.0.0.1:2077/static/pages/agents.html';
  globalThis.location.hash = '';
  globalThis.confirm = () => true;
  host.document.body.innerHTML = readBody(readFileSync(AGENTS_HTML, 'utf8'));
  patchDocumentGetElementById(host.document);
  await importFreshScript(AGENT_TASKS_JS);
  await wait(50);
  return { host, document: host.document, requests };
}

function click(document, selector) {
  const node = document.querySelector(selector);
  assert.ok(node, `找不到可点击节点 ${selector}`);
  document.dispatchEvent({ type: 'click', target: node });
}

test('AC3 设置页加载显示默认生效值、来源说明与控件', async () => {
  const run = await bootSettings();
  try {
    const { document } = run;
    const card = document.querySelector('#agentCallLimitCard');
    assert.ok(card, '通用设置面板存在智能体调用上限卡片');
    assert.equal(document.querySelector('#agentCallLimitInput').value, '30');
    assert.equal(document.querySelector('#agentCallLimitInput').getAttribute('min'), '1');
    assert.equal(document.querySelector('#agentCallLimitInput').getAttribute('max'), '500');
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：30 次/);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /默认安全初值/);
    assert.equal(document.querySelector('#agentCallLimitEnvNotice').classList.contains('hidden'), true);
    assert.equal(document.querySelector('#agentCallLimitError').classList.contains('hidden'), true);
    assert.equal(document.querySelector('#agentCallLimitSave').disabled, false);
    assert.ok(run.requests.some(item => item.method === 'GET' && item.url.endsWith('/api/settings/agent-call-limit')));
    assert.match(document.querySelector('#agentCallLimitCard').className, /bay-inset/);
  } finally {
    run.host.document.body.innerHTML = '';
  }
});

test('AC3 环境变量覆盖时只读提示并禁用输入与保存；非法环境变量明确提示', async () => {
  const run = await bootSettings({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/settings/agent-call-limit')) {
        return jsonResponse(makeSnapshot({
          value: 19,
          saved: true,
          effective: { value: 7, source: 'env' },
          env: { active: true, valid: true, value: 7 },
        }));
      }
      if (entry.url.includes('/api/agent/config')) {
        return jsonResponse(makeAgentConfig({ limit: 7, source: 'env' }));
      }
      return jsonResponse({});
    },
  });
  try {
    const { document } = run;
    assert.equal(document.querySelector('#agentCallLimitInput').disabled, true);
    assert.equal(document.querySelector('#agentCallLimitSave').disabled, true);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：7 次/);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /环境变量/);
    const notice = document.querySelector('#agentCallLimitEnvNotice');
    assert.equal(notice.classList.contains('hidden'), false);
    assert.match(notice.textContent, /GW_AGENT_MAX_MODEL_CALLS_PER_RUN=7/);
    assert.match(notice.textContent, /锁定/);
  } finally {
    run.host.document.body.innerHTML = '';
  }

  const invalidRun = await bootSettings({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/settings/agent-call-limit')) {
        return jsonResponse(makeSnapshot({
          effective: { value: null, source: 'env_invalid' },
          env: { active: true, valid: false, value: null },
        }));
      }
      return jsonResponse({});
    },
  });
  try {
    const { document } = invalidRun;
    assert.equal(document.querySelector('#agentCallLimitInput').disabled, true);
    assert.equal(document.querySelector('#agentCallLimitSave').disabled, true);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前未就绪/);
    const notice = document.querySelector('#agentCallLimitEnvNotice');
    assert.equal(notice.classList.contains('hidden'), false);
    assert.match(notice.textContent, /非法/);
  } finally {
    invalidRun.host.document.body.innerHTML = '';
  }
});

test('AC3 保存成功携带 CAS、更新 revision 与生效展示，并刷新 /api/agent/config', async () => {
  let revision = 1;
  let value = 30;
  const run = await bootSettings({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/settings/agent-call-limit')) {
        if (entry.method === 'PUT') {
          assert.deepEqual(entry.body, { max_model_calls_per_run: 12, expected_version: 1 });
          revision += 1;
          value = entry.body.max_model_calls_per_run;
          return jsonResponse(makeSnapshot({
            revision,
            value,
            saved: true,
            effective: { value, source: 'settings' },
          }));
        }
        return jsonResponse(makeSnapshot({
          revision,
          value,
          saved: revision > 1,
          effective: revision > 1 ? { value, source: 'settings' } : { value: 30, source: 'default' },
        }));
      }
      if (entry.url.includes('/api/agent/config')) {
        return jsonResponse(makeAgentConfig({ limit: value, source: 'settings' }));
      }
      return jsonResponse({});
    },
  });
  try {
    const { document } = run;
    const input = document.querySelector('#agentCallLimitInput');
    input.value = '12';
    input.dispatchEvent({ type: 'input', target: input });
    click(document, '#agentCallLimitSave');
    await wait(60);
    assert.match(document.querySelector('#agentCallLimitStatus').textContent, /已保存：单任务模型调用上限 12 次/);
    assert.match(document.querySelector('#agentCallLimitStatus').textContent, /无需重启/);
    assert.equal(document.querySelector('#agentCallLimitError').classList.contains('hidden'), true);
    assert.equal(document.querySelector('#agentCallLimitInput').value, '12');
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：12 次/);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /设置页保存值/);

    // 第二次保存必须使用刷新后的 revision=2。
    input.value = '15';
    input.dispatchEvent({ type: 'input', target: input });
    click(document, '#agentCallLimitSave');
    await wait(60);
    const puts = run.requests.filter(item => item.method === 'PUT');
    assert.equal(puts.length, 2);
    assert.deepEqual(puts[1].body, { max_model_calls_per_run: 15, expected_version: 2 });
  } finally {
    run.host.document.body.innerHTML = '';
  }
});

test('DoD 失败 400/409/500：报错可见、不伪造成功、保留输入且不推进 revision', async () => {
  for (const status of [400, 409, 500]) {
    const run = await bootSettings({
      fetchImpl: async entry => {
        if (entry.url.includes('/api/settings/agent-call-limit')) {
          if (entry.method === 'PUT') {
            const code = status === 409 ? 'VERSION_CONFLICT' : 'INVALID_AGENT_CALL_LIMIT';
            return jsonResponse({ detail: { code, message: `模拟失败 ${status}` } }, status);
          }
          return jsonResponse(makeSnapshot());
        }
        return jsonResponse({});
      },
    });
    try {
      const { document } = run;
      const input = document.querySelector('#agentCallLimitInput');
      input.value = '18';
      input.dispatchEvent({ type: 'input', target: input });
      click(document, '#agentCallLimitSave');
      await wait(40);
      const error = document.querySelector('#agentCallLimitError');
      assert.equal(error.classList.contains('hidden'), false, `status ${status} 错误可见`);
      assert.match(error.textContent, new RegExp(status === 409 ? '版本冲突' : `模拟失败 ${status}`));
      assert.equal(document.querySelector('#agentCallLimitStatus').classList.contains('hidden'), true, '不得显示成功');
      assert.equal(input.value, '18', '保留用户输入');
      assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：30 次/, '不伪造已保存');
      assert.equal(document.querySelector('#agentCallLimitSave').disabled, false);

      // 再次保存仍携带旧 revision=1，证明失败未推进本地版本。
      click(document, '#agentCallLimitSave');
      await wait(40);
      const puts = run.requests.filter(item => item.method === 'PUT');
      assert.equal(puts.length, 2);
      assert.equal(puts[1].body.expected_version, 1);
    } finally {
      run.host.document.body.innerHTML = '';
    }
  }
});

test('DoD 慢 300ms 与 2000ms：保存中禁用且不提前标成功，结束后状态正确', async () => {
  for (const delay of [300, 2000]) {
    const run = await bootSettings({
      fetchImpl: async entry => {
        if (entry.url.includes('/api/settings/agent-call-limit')) {
          if (entry.method === 'PUT') {
            await wait(delay);
            return jsonResponse(makeSnapshot({
              revision: 2,
              value: 21,
              saved: true,
              effective: { value: 21, source: 'settings' },
            }));
          }
          return jsonResponse(makeSnapshot());
        }
        if (entry.url.includes('/api/agent/config')) {
          return jsonResponse(makeAgentConfig({ limit: 21, source: 'settings' }));
        }
        return jsonResponse({});
      },
    });
    try {
      const { document } = run;
      const input = document.querySelector('#agentCallLimitInput');
      input.value = '21';
      input.dispatchEvent({ type: 'input', target: input });
      click(document, '#agentCallLimitSave');
      await wait(30);
      const saveBtn = document.querySelector('#agentCallLimitSave');
      assert.equal(saveBtn.disabled, true, `${delay}ms 保存中按钮禁用`);
      assert.match(saveBtn.textContent, /正在保存/);
      assert.equal(document.querySelector('#agentCallLimitStatus').classList.contains('hidden'), true, `${delay}ms 未返回不得提前标成功`);
      assert.equal(input.disabled, true);

      await wait(delay + 80);
      assert.equal(saveBtn.disabled, false);
      assert.equal(saveBtn.textContent, '保存上限');
      assert.match(document.querySelector('#agentCallLimitStatus').textContent, /已保存：单任务模型调用上限 21 次/);
      assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：21 次/);
    } finally {
      run.host.document.body.innerHTML = '';
    }
  }
});

test('DoD 乱序与取消：只采纳最新代际响应，切换分区后旧响应不覆盖输入', async () => {
  let getCount = 0;
  const pendingResolvers = [];
  const run = await bootSettings({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/settings/agent-call-limit')) {
        getCount += 1;
        if (getCount === 1) return jsonResponse(makeSnapshot());
        if (getCount === 2) {
          // 第二次读取延迟返回旧值
          return new Promise(resolve => {
            pendingResolvers.push(() => resolve(jsonResponse(makeSnapshot({
              revision: 2,
              value: 11,
              saved: true,
              effective: { value: 11, source: 'settings' },
            }))));
          });
        }
        return jsonResponse(makeSnapshot({
          revision: 3,
          value: 22,
          saved: true,
          effective: { value: 22, source: 'settings' },
        }));
      }
      if (entry.url.includes('/api/agent/config')) {
        return jsonResponse(makeAgentConfig({ limit: 22, source: 'settings' }));
      }
      return jsonResponse({});
    },
  });
  try {
    const { document } = run;
    assert.equal(document.querySelector('#agentCallLimitInput').value, '30');
    click(document, '#agentCallLimitReload'); // 第 2 次读取（挂起）
    await wait(10);
    // 切换到其他分区再切回，触发第 3 次读取并递增代际。
    click(document, '[data-section="smart-search"]');
    click(document, '[data-section="general"]');
    await wait(30);
    assert.equal(document.querySelector('#agentCallLimitInput').value, '22');
    // 旧代际响应此刻才到达，必须被丢弃。
    pendingResolvers.forEach(resolve => resolve());
    await wait(40);
    assert.equal(document.querySelector('#agentCallLimitInput').value, '22');
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：22 次/);
  } finally {
    run.host.document.body.innerHTML = '';
  }

  // 切换分区时保留未保存输入
  const dirtyRun = await bootSettings({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/settings/agent-call-limit')) return jsonResponse(makeSnapshot());
      return jsonResponse({});
    },
  });
  try {
    const { document } = dirtyRun;
    const input = document.querySelector('#agentCallLimitInput');
    input.value = '77';
    input.dispatchEvent({ type: 'input', target: input });
    click(document, '[data-section="smart-search"]');
    click(document, '[data-section="general"]');
    await wait(40);
    assert.equal(input.value, '77', '切回通用分区不覆盖用户未保存输入');
  } finally {
    dirtyRun.host.document.body.innerHTML = '';
  }
});

test('DoD 写后刷新失败：不回滚已保存成功提示，也不覆盖新保存值', async () => {
  const run = await bootSettings({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/settings/agent-call-limit')) {
        if (entry.method === 'PUT') {
          return jsonResponse(makeSnapshot({
            revision: 2,
            value: 16,
            saved: true,
            effective: { value: 16, source: 'settings' },
          }));
        }
        return jsonResponse(makeSnapshot());
      }
      if (entry.url.includes('/api/agent/config')) {
        return jsonResponse({ detail: { code: 'SERVICE_UNAVAILABLE', message: '模拟刷新失败' } }, 503);
      }
      return jsonResponse({});
    },
  });
  try {
    const { document } = run;
    const input = document.querySelector('#agentCallLimitInput');
    input.value = '16';
    input.dispatchEvent({ type: 'input', target: input });
    click(document, '#agentCallLimitSave');
    await wait(60);
    assert.match(document.querySelector('#agentCallLimitStatus').textContent, /已保存：单任务模型调用上限 16 次/);
    assert.equal(document.querySelector('#agentCallLimitStatus').classList.contains('hidden'), false);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /生效状态刷新失败/);
    assert.match(document.querySelector('#agentCallLimitEffective').textContent, /当前生效上限：16 次/);
    assert.equal(input.value, '16');
    assert.equal(document.querySelector('#agentCallLimitError').classList.contains('hidden'), true);
  } finally {
    run.host.document.body.innerHTML = '';
  }
});

test('AC3 智能体页就绪时展示当前上限与来源并允许创建六阶段任务', async () => {
  const run = await bootAgents({
    fetchImpl: async entry => {
      if (entry.url.includes('/api/asset-registry/projects')) {
        return jsonResponse({ projects: [{ project_id: 'prj_1', name: '测试项目' }] });
      }
      if (entry.url.includes('/api/agent/config')) {
        return jsonResponse(makeAgentConfig({ ready: true, limit: 12, source: 'settings' }));
      }
      return jsonResponse({});
    },
  });
  try {
    const { document } = run;
    const notice = document.querySelector('#agentTaskCallLimit');
    assert.match(notice.textContent, /单任务模型调用上限：12 次/);
    assert.match(notice.textContent, /设置页保存值/);
    const goSettings = document.querySelector('#agentTaskGoSettings');
    assert.equal(goSettings.classList.contains('hidden'), true);
    assert.equal(goSettings.getAttribute('href'), '/static/pages/settings.html?section=general');
    assert.equal(document.querySelector('#agentTaskCreate').disabled, false);
  } finally {
    run.host.document.body.innerHTML = '';
  }
});

test('AC3 智能体页未就绪时给出明确原因与前往设置页入口并禁用创建', async () => {
  const cases = [
    {
      name: 'env_invalid',
      config: makeAgentConfig({ ready: false, reason: 'model_call_limit_missing_or_invalid', limit: null, source: 'env_invalid' }),
      expect: /环境变量 GW_AGENT_MAX_MODEL_CALLS_PER_RUN 非法/,
    },
    {
      name: 'settings_invalid',
      config: makeAgentConfig({ ready: false, reason: 'model_call_limit_missing_or_invalid', limit: null, source: 'settings_invalid' }),
      expect: /配置文件损坏或含非法值/,
    },
    {
      name: 'provider_missing',
      config: makeAgentConfig({ ready: false, reason: 'provider_configuration_missing_or_invalid', limit: 30, source: 'default', providerReady: false }),
      expect: /模型配置未就绪/,
    },
  ];
  for (const item of cases) {
    const run = await bootAgents({
      fetchImpl: async entry => {
        if (entry.url.includes('/api/asset-registry/projects')) {
          return jsonResponse({ projects: [{ project_id: 'prj_1', name: '测试项目' }] });
        }
        if (entry.url.includes('/api/agent/config')) return jsonResponse(item.config);
        return jsonResponse({});
      },
    });
    try {
      const { document } = run;
      assert.match(document.querySelector('#agentTaskCallLimit').textContent, item.expect, item.name);
      const goSettings = document.querySelector('#agentTaskGoSettings');
      assert.equal(goSettings.classList.contains('hidden'), false, `${item.name} 显示前往设置页入口`);
      assert.match(goSettings.textContent, /前往设置页/);
      assert.equal(document.querySelector('#agentTaskCreate').disabled, true, `${item.name} 创建按钮禁用`);
      assert.match(document.querySelector('#agentTaskStatus').textContent, /未就绪/);
    } finally {
      run.host.document.body.innerHTML = '';
    }
  }
});
