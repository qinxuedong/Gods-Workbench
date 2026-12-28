/**
 * QIN-828: LibTV CLI 视频生成前端接入契约测试
 * 覆盖：
 * 1. api-settings.html 下拉选项、gw-native-select 账户档案选择器与缓存破坏版本号；
 * 2. api-settings.css 独立 .show-libtv 规则（零裸 hex，不改动三合一基线规则）；
 * 3. production-controller.js 支持 libtv_cli 视频协议；
 * 4. api-settings.js 多账户列表豁免、模型目录转换（含空白/控制字符过滤）、403 角色降级与 cli_profile_id 序列化。
 */

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const read = rel => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const apiHtml = read('web/embeds/api-settings.html');
const apiCss = read('web/css/pages/api-settings.css');
const apiJs = read('web/js/modules/api-settings.js');
const prodJs = read('web/js/controllers/production-controller.js');

function extractFunction(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `缺少函数 ${name}`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`无法截取函数 ${name}`);
}

describe('QIN-828 LibTV CLI 视频生成前端契约', () => {
  test('AC-FE-1: api-settings.html 提供 libtv_cli 选项、gw-native-select 档案选择器并刷新资源版本', () => {
    assert.match(apiHtml, /<option value="libtv_cli">LibTV CLI<\/option>/);
    assert.match(
      apiHtml,
      /<select\s+id="cliProfileInput"[^>]*class="[^"]*\bgw-native-select-input\b[^"]*"[^>]*data-gw-select="true"/,
      '新增 #cliProfileInput 必须使用 gw-native-select 公共规范'
    );
    assert.match(apiHtml, /api-settings\.css\?v=20261229-qin828/);
    assert.match(apiHtml, /api-settings\.js\?v=20261229-qin828/);
  });

  test('AC-FE-2: api-settings.css 独立声明 .show-libtv 规则且保持三合一基线与零裸 hex', () => {
    assert.match(
      apiCss,
      /\.api-settings-page:is\(\.show-jimeng,\.show-codex,\.show-gemini-cli\) :is\(#testUrlBtn,#probeAsyncBtn,\.image-request-mode-wrap\)/,
      '不得改动 settings-workbench-visual 基线断言的三合一选择器'
    );
    const libtvBlockMatch = apiCss.match(/\/\* LibTV CLI[\s\S]*?\.api-settings-page\.show-libtv \.libtv-cli-profile-field[^}]*\}/);
    assert.ok(libtvBlockMatch, '应存在独立的 LibTV CLI .show-libtv CSS 区块');
    assert.doesNotMatch(libtvBlockMatch[0], /#[0-9a-fA-F]{3,8}\b/, '.show-libtv 区块不得包含硬编码 hex 颜色');
    assert.match(apiCss, /\.api-settings-page\.show-libtv \.form\s*\{/);
  });

  test('AC-FE-3: production-controller.js SUPPORTED_VIDEO_PROTOCOLS 纳入 libtv_cli', () => {
    assert.match(
      prodJs,
      /const SUPPORTED_VIDEO_PROTOCOLS = new Set\(\['newapi_video', 'jimeng_cli', 'kling_cli', 'libtv_cli'\]\)/
    );
  });

  test('AC-FE-4: api-settings.js 正确配置 libtv 预设、多账户列表豁免、403 降级与 cli_profile_id 序列化', () => {
    assert.match(apiJs, /key:\s*'libtv'[\s\S]*?protocol:\s*'libtv'[\s\S]*?video_protocol:\s*'libtv_cli'[\s\S]*?cli_profile_id:\s*'default'/);
    assert.match(apiJs, /const CLI_PROTOCOLS = new Set\(\['jimeng', 'kling', 'codex', 'gemini-cli', 'libtv'\]\)/);
    assert.match(apiJs, /return proto === 'kling' \|\| proto === 'libtv' \|\| !CLI_PROTOCOLS\.has\(proto\)/);
    assert.match(apiJs, /if\(proto === 'libtv'\) return \['video'\]/);
    assert.match(apiJs, /\/api\/cli\/libtv\/models\?type=video&profile_id=/);
    assert.match(apiJs, /cli_profile_id:\(item\.protocol === 'kling' \|\| item\.protocol === 'libtv'\) \? \(item\.cli_profile_id \|\| 'default'\) : 'default'/);
    assert.match(apiJs, /error\?\.status === 403/);
    assert.match(apiJs, /libtvModelFetchGen/);
    assert.match(apiJs, /libtvProviderProfileGen/);
  });

  test('AC-FE-5: normalizeLibtvModelsToProbePayload 正确转换模型目录并过滤空白/控制字符 key', () => {
    const fn = new Function(`${extractFunction(apiJs, 'normalizeLibtvModelsToProbePayload')}\nreturn normalizeLibtvModelsToProbePayload;`)();
    const res = fn([
      { key: 'wan2.6-t2v', name: 'Wan 2.6 文生视频' },
      { key: 'bad key with space', name: 'Bad Space' },
      { key: 'bad\nkey', name: 'Bad Control' },
      { key: 'wan2.6-t2v', name: 'Duplicate' },
      { key: 'kling-v2', name: '' },
    ]);
    assert.equal(res.ok, true);
    assert.deepEqual(res.all, ['wan2.6-t2v', 'kling-v2']);
    assert.deepEqual(res.video_models, ['wan2.6-t2v', 'kling-v2']);
    assert.deepEqual(res.model_names, {
      'wan2.6-t2v': 'Wan 2.6 文生视频',
      'kling-v2': 'kling-v2',
    });
    assert.deepEqual(res.model_names_by_kind.video, res.model_names);
  });
});
