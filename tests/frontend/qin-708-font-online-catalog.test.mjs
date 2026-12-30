import { readCssAggregate } from './css-aggregate.mjs';
/**
 * QIN-708（GitHub #942）：在线字库目录、视口页稀疏加载、预览开关与安装/卸载前端护栏。
 *
 * 断言面：
 * - AC1：Browse 走 /api/fonts/catalog，Installed 按需 /api/fonts/library；来源/语言/脚本筛选与统一 facets；
 * - AC2：视口页稀疏加载（pageIndex = floor(renderedStart / limit)）、页缓存上限 24、并发上限 2、同签名不重复请求；
 * - AC3：在线预览默认关闭，开启后才按渲染窗口请求 /api/fonts/preview；FontFace 仍受代际守卫；
 * - AC4：安装/卸载/系统开关只经服务端 API，不写本地存储；设置收口字体工作区浮层；
 * - 卫生登记：issue-942 分片与 node-files.txt。
 */
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import test from 'node:test';

const FONTS = readFileSync(
    new URL('../../web/js/modules/asset-manager/fonts.js', import.meta.url),
    'utf8'
);
const CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
const NODE_FILES = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');
const SHARD_URL = new URL('../hygiene/fixtures/admissions/issue-942.json', import.meta.url);
const CATALOG = readFileSync(
    new URL('../contracts/assets/test_qin_708_font_catalog.py', import.meta.url),
    'utf8'
);

function functionSource(text, name) {
    let start = text.indexOf(`function ${name}(`);
    if (start < 0) start = text.indexOf(`async function ${name}(`);
    assert.ok(start >= 0, `缺少函数：${name}`);
    let depth = 0;
    for (let index = text.indexOf('{', start); index < text.length; index += 1) {
        if (text[index] === '{') depth += 1;
        else if (text[index] === '}') {
            depth -= 1;
            if (depth === 0) return text.slice(start, index + 1);
        }
    }
    assert.fail(`函数未闭合：${name}`);
}

test('AC1 数据源与来源筛选：Browse 走 catalog，Installed 按需 library', () => {
    assert.match(FONTS, /const FONTS_CATALOG_URL = '\/api\/fonts\/catalog'/);
    assert.match(FONTS, /const FONTS_LIBRARY_URL = '\/api\/fonts\/library'/);
    assert.match(FONTS, /source: 'google-fonts'|'google-fonts': 'Google Fonts'/);
    assert.match(FONTS, /noto: 'Noto'/);
    assert.match(FONTS, /data-fonts-filter-\$\{kind\}/);
    assert.match(FONTS, /source=\$\{encodeURIComponent\(fontsFilters\.source\)\}/);
    assert.match(FONTS, /show=\$\{encodeURIComponent\(fontsFilters\.show\)\}/);
    const fetchCatalog = functionSource(FONTS, 'fetchFontsCatalogPage');
    assert.match(fetchCatalog, /fontsCatalogQuery\(pageIndex \* fontsCatalog\.limit\)/, '稀疏页必须按页自己的 offset 请求');
    assert.match(functionSource(FONTS, 'fetchFontsLibrary'), /FONTS_LIBRARY_URL/);
    assert.match(FONTS, /installed_total/);
});

test('AC2 视口页稀疏加载、页缓存与并发上限、同签名去重', () => {
    assert.match(FONTS, /const FONTS_PAGE_LIMIT = 60/);
    assert.match(FONTS, /const FONTS_PAGE_CACHE_LIMIT = 24/);
    assert.match(FONTS, /const FONTS_PAGE_CONCURRENCY = 2/);
    const ensurePages = functionSource(FONTS, 'ensureFontsCatalogPages');
    assert.match(ensurePages, /Math\.floor\(start \/ limit\)/);
    assert.match(ensurePages, /Math\.floor\(Math\.max\(0, end - 1\) \/ limit\)/);
    assert.match(functionSource(FONTS, 'trimFontsCatalogPages'), /fontsCatalog\.pages\.delete\(pageIndex\)/);
    assert.match(functionSource(FONTS, 'pumpFontsCatalogQueue'), /fontsCatalog\.loading\.size < FONTS_PAGE_CONCURRENCY/);
    const repaint = functionSource(FONTS, 'repaintFontsStageList');
    assert.match(repaint, /signature === fontsCatalog\.signature && tabReady/, '同签名重复操作不得重复请求');
    assert.match(functionSource(FONTS, 'paintFontsStageRows'), /fontsStageRowCount\(\) \* FONTS_ROW_HEIGHT/);
    assert.match(FONTS, /pageIndex \* limit >= fontsCatalog\.total/, '越界页不得发起请求');
});

test('AC3 在线预览默认关闭，开启后才按窗口请求 /preview', () => {
    assert.match(FONTS, /const FONTS_PREVIEW_URL = '\/api\/fonts\/preview'/);
    assert.match(FONTS, /let fontsPreviewEnabled = false/);
    assert.match(FONTS, /data-fonts-preview-toggle/);
    const loadFace = functionSource(FONTS, 'fontsLoadFace');
    // QIN-709：关闭态与代际校验下沉到统一入队/执行函数，语义等价。
    assert.match(
        FONTS,
        /if \(origin !== 'local' && !fontsPreviewEnabled\) return;/,
        '默认关闭时不得入队在线字面，也就不会构造在线 FontFace'
    );
    assert.match(loadFace, /fontsEnqueuePreview\(face, familyId\)/, '加载入口统一转入队函数');
    assert.match(functionSource(FONTS, 'fontsRunPreview'), /generation !== fontsFaceGeneration \|\| activeTab !== 'fonts'/);
    assert.match(functionSource(FONTS, 'fontsRemoteFaceUrl'), /body: JSON\.stringify\(\{family_id: String\(familyId \|\| ''\), face_key: fontsFaceKey\(face\)\}\)/);
    assert.match(FONTS, /data-fonts-face-key/);
});

test('AC4 安装/卸载/系统开关/设置只走服务端 API', () => {
    assert.match(FONTS, /const FONTS_INSTALL_URL = '\/api\/fonts\/install'/);
    assert.match(FONTS, /const FONTS_INSTALLED_URL = '\/api\/fonts\/installed'/);
    assert.match(FONTS, /const FONTS_SETTINGS_URL = '\/api\/fonts\/settings'/);
    assert.match(functionSource(FONTS, 'installFontsFamily'), /family_id:[\s\S]*?face_keys:[\s\S]*?system:[\s\S]*?method: 'POST'/);
    assert.match(functionSource(FONTS, 'uninstallFontsEntry'), /method: 'DELETE'/);
    assert.match(functionSource(FONTS, 'saveFontsSettings'), /method: 'PUT'/);
    const systemPreference = functionSource(FONTS, 'setFontsSystemPreference');
    assert.match(systemPreference, /saveFontsSettings\(\{system_install_default:/);
    assert.doesNotMatch(FONTS, /localStorage/, '字体工作区不得写本地存储');
    assert.match(FONTS, /data-fonts-settings-layer/);
    assert.match(FONTS, /data-fonts-install-family/);
    assert.match(FONTS, /data-fonts-uninstall-family/);
    assert.match(CSS, /asset-fonts-settings-layer/);
    assert.match(CSS, /asset-fonts-skeleton-row/);
});

test('AC5 预览失败可见可重试，点击预览即先清失败标记', () => {
    assert.match(FONTS, /data-fonts-face-retry/);
    assert.match(FONTS, /data-fonts-face-status-key/);
    assert.match(FONTS, /data-fonts-face-error-key/);
    assert.match(FONTS, /预览失败/);
    const retry = functionSource(FONTS, 'fontsRetryFace');
    assert.ok(
        retry.indexOf('fontsPreviewFailed.delete(key)') < retry.indexOf('fontsEnqueuePreview('),
        '重试必须先清失败标记再加载'
    );
    const click = functionSource(FONTS, 'handleFontsClick');
    assert.match(click, /target\.closest\('\[data-fonts-face-retry\]'\)/);
    const previewAt = click.indexOf("target.closest('[data-fonts-face-preview], [data-fonts-preview-cta]')");
    assert.ok(previewAt >= 0);
    assert.ok(
        click.indexOf('fontsPreviewFailed.delete(faceKey)') > previewAt,
        '点击预览必须清掉该字面的失败标记后才加载'
    );
    const mark = functionSource(FONTS, 'fontsMarkFaceState');
    assert.match(mark, /node\.textContent = failed \? '预览失败'/, '失败态必须有可见文案');
    assert.match(mark, /data-fonts-face-retry/);
    assert.match(CSS, /asset-fonts-face-status\.is-error/);
    assert.match(CSS, /asset-fonts-face-retry\[hidden\]/);
});

test('AC5 设置在工作区初始化即加载，安装使用已加载值', () => {
    const ensure = functionSource(FONTS, 'ensureFontsSettings');
    assert.match(ensure, /loadFontsSettings\(\)/);
    const render = functionSource(FONTS, 'renderFontsManager');
    assert.ok(render.includes('ensureFontsSettings()'), '进入字体工作区必须加载持久化设置');
    assert.ok(
        render.indexOf('ensureFontsSettings()') < render.indexOf('ensureFontsLibrary()'),
        '设置加载必须先于字库请求'
    );
    const install = functionSource(FONTS, 'installFontsFamily');
    assert.match(install, /await ensureFontsSettings\(\)/);
    assert.match(install, /fontsSettings\.system_install_default/);
    assert.match(functionSource(FONTS, 'openFontsSettings'), /ensureFontsSettings\(\)/);
});

test('AC5 详情浮层提供系统字体开关并对已安装家族发 PATCH', () => {
    assert.match(FONTS, /data-fonts-family-system/);
    const toggle = functionSource(FONTS, 'toggleFontsFamilySystem');
    assert.match(toggle, /method: 'PATCH'/);
    assert.match(toggle, /FONTS_INSTALLED_URL/);
    assert.match(toggle, /system: next/);
    assert.match(
        functionSource(FONTS, 'renderFontsDetailOverlay'),
        /renderFontsDetailSystemToggle\(family\)/,
        '详情浮层必须渲染系统字体开关'
    );
    assert.match(functionSource(FONTS, 'renderFontsDetailSystemToggle'), /role="switch"/);
    assert.match(functionSource(FONTS, 'handleFontsClick'), /target\.closest\('\[data-fonts-family-system\]'\)/);
    assert.doesNotMatch(FONTS, /同步安装到系统字体目录 · 默认关闭/, '开关文案必须随状态刷新');
    assert.match(
        CSS,
        /\.asset-fonts-row-actions \.asset-fonts-badge\.is-face-error \{ display:inline-flex; \}/,
        '724 窄屏必须保留失败徽标'
    );
});

test('卫生登记：issue-942 分片与 node-files.txt 字典序包含本票用例', () => {
    assert.ok(existsSync(SHARD_URL), '缺少 issue-942 卫生分片');
    const shard = JSON.parse(readFileSync(SHARD_URL, 'utf8'));
    assert.equal(shard.issue, 942);
    assert.ok(shard.files.includes('gw/fonts/catalog.py'));
    assert.ok(shard.files.includes('gw/fonts/downloader.py'));
    assert.ok(shard.files.includes('gw/fonts/install.py'));
    assert.ok(shard.files.includes('gw/fonts/indexes/google-fonts.json'));
    assert.ok(shard.files.includes('tests/frontend/qin-708-font-online-catalog.test.mjs'));
    assert.ok(shard.files.includes('tests/hygiene/fixtures/admissions/issue-942.json'));
    const listed = NODE_FILES.split(/\r?\n/).filter(Boolean);
    assert.ok(listed.includes('tests/frontend/qin-708-font-online-catalog.test.mjs'));
    assert.deepEqual([...listed].sort(), listed, 'node-files.txt 必须保持字典序');
    assert.match(CATALOG, /FONT_INDEX_INTEGRITY/);
});
