"""Cross-frontend-backend contract tests for QIN-764 orchestration payloads.

Verifies that the actual JSON payloads emitted by web/js/controllers/production-controller.js
for stage_auto, copilot, and cross_stage_auto resolve to the exact intended stage_range and
stop_gates in gw.episode_pipeline.service._resolve_stage_range (preventing S2-S6 from falling
back to S1).
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from gw.episode_pipeline import service as episode_service

REPO_ROOT = Path(__file__).resolve().parents[3]


def _capture_frontend_orchestration_payloads() -> dict[str, dict]:
    """Execute the real production-controller.js in Node and capture emitted /orchestration/run bodies."""
    node_bin = shutil.which("node")
    if not node_bin:
        pytest.skip("node binary unavailable in this environment")

    script = r"""
const fs = require('fs');
const vm = require('vm');
const path = require('path');

const root = process.argv[1];
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

function makeEl(id, extra = {}) {
  return {
    id,
    value: '',
    textContent: '',
    innerHTML: '',
    hidden: false,
    disabled: false,
    attrs: {},
    classList: { toggle() {}, add() {}, remove() {} },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    removeAttribute(k) { delete this.attrs[k]; },
    addEventListener() {},
    removeEventListener() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    ...extra
  };
}

const byId = new Map([
  ['productionStageRail', makeEl('productionStageRail')],
  ['stageContentEditor', makeEl('stageContentEditor')],
  ['stageEditSummary', makeEl('stageEditSummary')],
  ['stageSaveStatus', makeEl('stageSaveStatus')],
  ['orchStartStage', makeEl('orchStartStage', { value: 'S2' })],
  ['orchEndStage', makeEl('orchEndStage', { value: 'S5' })],
  ['orchMaxModelCalls', makeEl('orchMaxModelCalls', { value: '9' })],
  ['orchStatusReadout', makeEl('orchStatusReadout')],
]);

const captured = [];
const pipeline = {
  pipeline_id: 'pipe-contract',
  project_id: 'proj-contract',
  version: 1,
  backbone_stages: ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'].map(code => ({
    stage_code: code,
    version: 1,
    status: 'draft',
    current_content: { text: code }
  })),
  orchestration: { status: 'idle' },
  production_context: { episodes: [] }
};

const document = {
  readyState: 'complete',
  activeElement: null,
  getElementById: id => byId.get(id) || null,
  querySelector: () => null,
  querySelectorAll: sel => sel.includes('orchStopGate') ? [{ value: 'S3' }, { value: 'S5' }] : [],
  addEventListener() {},
  removeEventListener() {}
};

const query = '?project_id=proj-contract&pipeline_id=pipe-contract&stage=S3';
const win = {
  location: { href: '/static/pages/production.html' + query, search: query },
  history: { replaceState() {} },
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  fetch: async (url, opts = {}) => {
    if (url.endsWith('/orchestration/run')) {
      const body = JSON.parse(opts.body);
      captured.push(body);
      return { ok: true, status: 202, json: async () => ({ status: 'running', mode: body.mode, stage_range: body.stage_range }) };
    }
    if (url.startsWith('/api/projects/')) {
      return { ok: true, status: 200, json: async () => ({ project: { project_id: 'proj-contract', name: 'Contract' } }) };
    }
    if (url.startsWith('/api/episode-pipelines?')) {
      return { ok: true, status: 200, json: async () => ({ pipelines: [pipeline] }) };
    }
    return { ok: true, status: 200, json: async () => ({ pipeline, manifest: { tracks: [] } }) };
  }
};
win.window = win;
win.document = document;

const ctx = vm.createContext({
  window: win,
  document,
  location: win.location,
  localStorage: win.localStorage,
  fetch: win.fetch,
  URL,
  URLSearchParams,
  AbortController,
  console,
  setTimeout,
  clearTimeout
});

for (const rel of [
  'web/js/modules/episode-pipeline/episode-backbone.js',
  'web/js/modules/production/production-state.js',
  'web/js/modules/production/production-backbone-helpers.js',
  'web/js/modules/production/production-stage-view.js',
  'web/js/modules/production/production-episode-modal.js',
  'web/js/modules/production/production-stage-editor.js',
  'web/js/modules/production/production-conflict-modal.js',
  'web/js/modules/production/production-orchestration.js',
  'web/js/modules/production/production-timeline.js',
  'web/js/modules/production/production-timeline-lut.js',
  'web/js/modules/production/production-review-gate.js',
  'web/js/modules/production/production-routing.js',
  'web/js/modules/production/production-scene-catalog.js',
  'web/js/modules/production/production-s5-s6-media.js',
  'web/js/modules/production/production-s5-s6-tasks.js',
  'web/js/controllers/production-controller.js',
]) {
  vm.runInContext(read(rel), ctx, { filename: rel });
}

(async () => {
  await new Promise(r => setTimeout(r, 30));
  const api = win.WorkbenchProduction;
  await api.startOrchestration('stage_auto');
  await api.startOrchestration('copilot');
  await api.startOrchestration('cross_stage_auto');
  process.stdout.write(JSON.stringify({
    stage_auto: captured[0],
    copilot: captured[1],
    cross_stage_auto: captured[2]
  }));
})();
"""
    proc = subprocess.run(  # noqa: S603  # 测试以参数列表调用本地隔离进程，不启用 shell
        [node_bin, "-e", script, str(REPO_ROOT)],
        capture_output=True,
        text=True,
        check=True,
        timeout=30,
    )
    return json.loads(proc.stdout)


def test_qin_764_frontend_orchestration_payloads_match_backend_stage_resolution() -> None:
    """Real frontend payloads from S3 must resolve to S3 (not S1) in backend _resolve_stage_range."""
    payloads = _capture_frontend_orchestration_payloads()

    stage_auto_payload = payloads["stage_auto"]
    assert stage_auto_payload["target_stage"] == "S3"
    stage_auto_range = episode_service._resolve_stage_range("stage_auto", stage_auto_payload)
    assert stage_auto_range == ["S3"]
    # Backend default stop_gates for stage_auto when stop_gates is omitted is [stage_range[0]]
    assert "stop_gates" not in stage_auto_payload
    assert [stage_auto_range[0]] == ["S3"]

    copilot_payload = payloads["copilot"]
    assert copilot_payload["target_stage"] == "S3"
    copilot_range = episode_service._resolve_stage_range("copilot", copilot_payload)
    assert copilot_range == ["S3"]

    cross_payload = payloads["cross_stage_auto"]
    assert cross_payload["from_stage"] == "S2"
    assert cross_payload["to_stage"] == "S5"
    cross_range = episode_service._resolve_stage_range("cross_stage_auto", cross_payload)
    assert cross_range == ["S2", "S3", "S4", "S5"]
    assert cross_payload["stop_gates"] == ["S3", "S5"]
    assert cross_payload["max_model_calls"] == 9
