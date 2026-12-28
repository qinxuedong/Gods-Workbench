import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('QIN-823 AC3/AC4: 素材库顶部搜索框语义模式提示与 VLM 图片自动打标入口已接线', () => {
  const assetManager = fs.readFileSync(
    path.join(ROOT, 'web/js/modules/asset-manager.js'),
    'utf8',
  );
  const controller = fs.readFileSync(
    path.join(ROOT, 'web/js/controllers/assets-controller.js'),
    'utf8',
  );

  // 搜索占位提示更新为包含画面内容
  assert.match(assetManager, /placeholder="搜索文件名 \/ 标签 \/ 画面内容 \/ ID"/);
  // 响应读取 search_mode 与 semantic_reason 并渲染双轨/引导徽标
  assert.match(assetManager, /registrySearchMode\s*=\s*String\(data\.search_mode/);
  assert.match(assetManager, /data-search-mode="hybrid"/);
  assert.match(assetManager, /data-open-visual-search-settings/);
  assert.match(assetManager, /仅关键词 · 开启搜图/);

  // 视觉向量补跑文案覆盖图片+镜头
  assert.match(assetManager, /补跑视觉向量（图片\+镜头）/);
  assert.match(controller, /补跑视觉向量（图片\+镜头）/);

  // QIN-726 VLM 图片自动打标入口：来源根右键菜单 + 多选工具栏 + 外壳侧栏菜单
  assert.match(assetManager, /\/api\/asset-registry\/content-labels\/jobs/);
  assert.match(assetManager, /data-asset-organize-content-labels/);
  assert.match(assetManager, /data-registry-content-labels/);
  assert.match(assetManager, /VLM 图片自动打标/);
  assert.match(controller, /id:\s*'content-labels'/);
  assert.match(controller, /\/api\/asset-registry\/content-labels\/jobs/);
  assert.match(controller, /let contentLabelButton = null;/);
});

test('QIN-823 AC5: 设置页展示图片+镜头向量计数与 FP16 ONNX 一键下载控件', () => {
  const settingsHtml = fs.readFileSync(
    path.join(ROOT, 'web/pages/settings.html'),
    'utf8',
  );

  assert.match(settingsHtml, /视觉语义检索（图片 \+ 镜头）/);
  assert.match(settingsHtml, /id="shotVectorMirror"/);
  assert.match(settingsHtml, /id="shotVectorDownloadBtn"/);
  assert.match(settingsHtml, /id="shotVectorDownloadProgress"/);
  assert.match(settingsHtml, /\/api\/asset-registry\/shot-vectors\/download/);
  assert.match(settingsHtml, /image_vector_count/);
  assert.match(settingsHtml, /hf-mirror/);
});
