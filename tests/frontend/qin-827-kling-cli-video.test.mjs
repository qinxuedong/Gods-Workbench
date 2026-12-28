/**
 * QIN-827: 可灵 CLI 接入真实视频生成（kling_cli 协议）前端回归测试
 * 覆盖：API 设置页 LibTV 对称模式、cli_profile_id 选择器与灵感值提示、
 * #fetchModelsBtn 分流 /api/cli/kling/models、editor 403 只读降级、
 * 双主题 CSS 规范、production-controller.js 与 episode-pipeline.js 409 兼容。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../..');

const apiSettingsHtml = fs.readFileSync(
  path.join(REPO_ROOT, 'web/embeds/api-settings.html'),
  'utf8',
);
const apiSettingsJs = fs.readFileSync(
  path.join(REPO_ROOT, 'web/js/modules/api-settings.js'),
  'utf8',
);
const apiSettingsCss = fs.readFileSync(
  path.join(REPO_ROOT, 'web/css/pages/api-settings.css'),
  'utf8',
);
const productionControllerJs = fs.readFileSync(
  path.join(REPO_ROOT, 'web/js/controllers/production-controller.js'),
  'utf8',
);
const episodePipelineJs = fs.readFileSync(
  path.join(REPO_ROOT, 'web/js/modules/episode-pipeline.js'),
  'utf8',
);

test('AC1/AC6: api-settings.html 包含 kling 协议、kling_cli 视频接口、cliProfileIdInput 与灵感值提示且不新增 #klingCliPanel', () => {
  assert.match(apiSettingsHtml, /<option value="kling">可灵 CLI \(Kling\)<\/option>/);
  assert.match(apiSettingsHtml, /<option value="kling_cli">可灵 CLI \(Kling\)<\/option>/);
  assert.match(apiSettingsHtml, /id="klingProviderConfigBlock"/);
  assert.match(apiSettingsHtml, /id="cliProfileIdInput"[^>]*class="gw-native-select"/);
  assert.match(apiSettingsHtml, /id="klingCreditsHint"[^>]*>.*灵感值.*<\/p>/);
  assert.doesNotMatch(apiSettingsHtml, /id="klingCliPanel"/);
  assert.match(apiSettingsHtml, /api-settings\.js\?v=20261228-qin827/);
  assert.match(apiSettingsHtml, /api-settings\.css\?v=20261228-qin827/);
});

test('AC1/AC2: api-settings.js 遵循 LibTV 对称模式并豁免 kling 在 #providerList 展示与回显', () => {
  // 预设模板、CLI_PROTOCOLS 与 API_PROTOCOLS 均包含 kling
  assert.match(apiSettingsJs, /key:\s*'kling'.*protocol:\s*'kling'.*video_protocol:\s*'kling_cli'.*cli_profile_id:\s*'default'/);
  assert.match(apiSettingsJs, /const CLI_PROTOCOLS = new Set\(\['jimeng', 'kling', 'codex', 'gemini-cli'\]\)/);
  assert.match(apiSettingsJs, /const API_PROTOCOLS = \['openai', 'apimart', 'gemini', 'grok', 'volcengine', 'jimeng', 'kling', 'codex', 'gemini-cli'\]/);

  // 严禁在 cliDefs 中新增 {kind:'kling'}
  assert.doesNotMatch(apiSettingsJs, /kind:\s*'kling'/);

  // renderProviderList 豁免 kling
  assert.match(apiSettingsJs, /return proto === 'kling' \|\| !CLI_PROTOCOLS\.has\(proto\)/);

  // renderEditor 保留 kling 协议回显，不覆写为 openai
  assert.match(apiSettingsJs, /protocolInput\.value = rawProto === 'kling'\s*\?\s*'kling'/);

  // availableModelTabsForProvider 对 kling 返回 video（或 video+audio）
  assert.match(apiSettingsJs, /if\(proto === 'kling'\) return hasAudio \? \['video', 'audio'\] : \['video'\]/);

  // syncEditor 与 saveProviders 均包含 kling_cli 与 cli_profile_id
  assert.match(apiSettingsJs, /videoProtocolInput\?\.value === 'kling_cli'/);
  assert.match(apiSettingsJs, /cli_profile_id:item\.protocol === 'kling'/);
});

test('AC3/AC7: api-settings.js 拉取模型分流至 /api/cli/kling/models、含在途取消与 editor 403 只读降级', () => {
  assert.match(apiSettingsJs, /function klingProviderInvalidateInFlight\(\)/);
  assert.match(apiSettingsJs, /\/api\/cli\/kling\/profiles/);
  assert.match(apiSettingsJs, /\/api\/cli\/kling\/models\?profile_id=/);
  assert.match(apiSettingsJs, /klingProviderProfileGen/);
  assert.match(apiSettingsJs, /klingProviderModelsGen/);
  assert.match(apiSettingsJs, /err\?\.status === 403/);
  assert.match(apiSettingsJs, /error\?\.status === 403/);
  assert.match(apiSettingsJs, /err\.status === 403/);
});

test('AC6/视觉红线: api-settings.css 独立新增 .show-kling 且不破坏原即梦/Codex/Gemini 选择器，无硬编码 hex', () => {
  // 保留原选择器（settings-workbench-visual.test.mjs:87 依赖）
  assert.match(
    apiSettingsCss,
    /\.api-settings-page:is\(\.show-jimeng,\.show-codex,\.show-gemini-cli\) :is\(#testUrlBtn,#probeAsyncBtn,\.image-request-mode-wrap\) \{ display:none; \}/,
  );
  // 独立新增 .show-kling 规则
  assert.match(apiSettingsCss, /\.show-kling \.api-base-url-field/);
  assert.match(apiSettingsCss, /\.api-settings-page\.show-kling :is\(#testUrlBtn,#probeAsyncBtn,\.image-request-mode-wrap\) \{ display:none; \}/);

  // 新增样式段仅消费语义 token，无硬编码 hex 颜色
  const idx = apiSettingsCss.indexOf('.kling-provider-config');
  assert.ok(idx > 0);
  const snippet = apiSettingsCss.slice(idx, idx + 450);
  assert.doesNotMatch(snippet, /#[0-9a-fA-F]{3,8}\b/);
  assert.match(snippet, /var\(--panel-raised\)/);
  assert.match(snippet, /var\(--muted\)/);
});

test('AC2/AC5: production-controller.js 放行 kling_cli，episode-pipeline.js 409 保持 submitting', () => {
  assert.match(
    productionControllerJs,
    /const SUPPORTED_VIDEO_PROTOCOLS = new Set\(\['newapi_video', 'jimeng_cli', 'kling_cli'\]\)/,
  );
  // 核验 episode-pipeline.js 对 409 不清空 videoSubmission（409 不在清空列表中）
  assert.match(episodePipelineJs, /\[400,\s*401,\s*403,\s*404,\s*422\]/);
});
