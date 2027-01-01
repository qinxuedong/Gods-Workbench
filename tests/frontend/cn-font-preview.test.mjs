/**
 * QIN-709（GitHub #943）：国内开源中文字体索引、授权分级与大体积预览前端护栏。
 *
 * 断言面：
 * - AC2：guide 家族渲染「官方获取」只读区块 + 复制按钮，不出现外部跳转；
 * - AC3：大体积字面不随窗口自动下载，必须显式点击；所有入口共用并发 ≤2 的预览队列，
 *        离页/筛选/关闭开关统一 abort 在途请求；
 * - AC4：中文简/繁筛选与中文试排自动切换（用户编辑后不覆盖）。
 */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import { readCssAggregate } from './css-aggregate.mjs';

const FONTS = readFileSync(new URL('../../web/js/modules/asset-manager/fonts.js', import.meta.url), 'utf8');
const CSS = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
const NODE_FILES = readFileSync(new URL('./node-files.txt', import.meta.url), 'utf8');
const CATALOG = readFileSync(new URL('../../gw/fonts/indexes/cn-fonts.json', import.meta.url), 'utf8');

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

test('AC3 大体积字面不自动下载，需显式点击预览', () => {
    assert.match(FONTS, /const FONTS_AUTO_PREVIEW_MAX_BYTES = 8 \* 1024 \* 1024;/, '自动预览阈值须为 8 MiB');
    assert.match(
        FONTS,
        /if \(!explicit && origin !== 'local' && !face\.cached && fontsPreviewNeedsExplicitClick\(face\)\) return;/,
        '超过阈值的远端字面不得入队，除非显式点击'
    );
    assert.match(functionSource(FONTS, 'fontsLoadFace'), /fontsEnqueuePreview\(face, familyId\)/, '旧入口须统一转入队函数');
    assert.match(functionSource(FONTS, 'fontsPreviewNeedsExplicitClick'), /face\?\.size/, '阈值判定须基于字面字节数');
    const row = functionSource(FONTS, 'renderFontsFamilyRow');
    assert.match(row, /data-fonts-preview-cta=/, '列表行须给出点击预览入口');
    assert.match(row, /首次需下载/, '须如实展示首次下载体积');
});

test('AC3 所有入口共用并发 ≤2 的预览队列并可统一取消', () => {
    assert.match(FONTS, /const FONTS_PREVIEW_CONCURRENCY = 2;/, '并发上限须为 2');
    const pump = functionSource(FONTS, 'fontsPumpPreviewQueue');
    assert.match(pump, /fontsPreviewActive\.size < FONTS_PREVIEW_CONCURRENCY/, '派发必须受并发上限约束');
    assert.doesNotMatch(functionSource(FONTS, 'fontsLoadFace'), /fetch\(/, '旧入口不得绕过队列直接请求');
    const previewEntries = [
        functionSource(FONTS, 'scheduleFontsVisibleFaces'),
        functionSource(FONTS, 'fontsRetryFace'),
        functionSource(FONTS, 'renderFontsDetailFaceActions'),
    ].join('\n');
    assert.match(previewEntries, /data-fonts-preview-cta=/, '详情页大字体同样走点击入口');
    assert.match(functionSource(FONTS, 'fontsRunPreview'), /AbortController/, '在途请求必须可 abort');
    assert.match(functionSource(FONTS, 'fontsRunPreview'), /AbortError/, '取消不得记作预览失败');
    const cancelWork = functionSource(FONTS, 'fontsCancelPreviewWork');
    assert.match(cancelWork, /fontsPreviewQueue\.length = 0;/, '取消须清空等待队列');
    assert.match(cancelWork, /fontsPreviewAbortAll\(\);/, '取消须 abort 在途请求');
    assert.match(functionSource(FONTS, 'fontsInvalidateFaces'), /fontsCancelPreviewWork\(\);[\s\S]*?fontsReleaseAllFaces\(\);/, '统一收口函数须先取消再释放');
    assert.match(functionSource(FONTS, 'cancelFontsAsyncOperations'), /fontsInvalidateFaces\(\);/, '离页须走统一收口');
});

test('AC2 guide 家族只读官方获取信息，不做外跳', () => {
    const distribution = functionSource(FONTS, 'renderFontsDetailDistribution');
    assert.match(distribution, /data-fonts-official-copy=/, '须提供复制链接按钮');
    assert.match(distribution, /本地导入/, '须给出本地导入说明');
    assert.doesNotMatch(distribution, /<a\s|window\.open|target="_blank"/, '不得出现外部跳转');
    const copy = functionSource(FONTS, 'copyFontsOfficialUrl');
    assert.match(copy, /navigator\?\.clipboard\?\.writeText/, '复制须走剪贴板 API');
    const overlay = functionSource(FONTS, 'renderFontsDetailOverlay');
    assert.match(overlay, /renderFontsDetailDistribution\(family\)/, '详情浮层须接入官方获取区块');
    assert.match(overlay, /aria-disabled="true"/, 'guide 家族安装按钮须禁用并说明原因');
    assert.match(FONTS, /'cn-fonts': '国内开源中文字体'/, '来源展示名须登记');
});

test('AC4 中文简/繁样张自动切换且不覆盖用户输入', () => {
    const presets = FONTS.match(/const FONTS_PRESETS = \[[\s\S]*?\n\];/);
    assert.ok(presets, '缺少预设常量');
    assert.match(presets[0], /id: 'zh-hans'/, '须有简体试排预设');
    assert.match(presets[0], /id: 'zh-hant'/, '须有繁体试排预设');
    const apply = functionSource(FONTS, 'applyFontsChineseSpecimen');
    assert.match(apply, /if \(fontsSpecimen\.dirty\) return;/, '用户手动编辑后不得自动覆盖');
    assert.match(apply, /syncFontsPresetButtons\(\);/, '切换后须同步预设按钮态');
    assert.match(functionSource(FONTS, 'toggleFontsFilter'), /kind === 'language'[\s\S]*?applyFontsChineseSpecimen/, '语言筛选变化须触发样张切换');
    assert.match(functionSource(FONTS, 'openFontFamilyDetail'), /applyFontsChineseSpecimen/, '打开中文家族详情须切到中文试排');
  assert.match(FONTS, /fontsSpecimen\.dirty = true;/, '手动编辑须置脏位');
});

test('AC1 内置索引与卫生登记齐备', () => {
    const payload = JSON.parse(CATALOG);
    assert.equal(payload.version, '1.3');
    assert.equal(payload.families.length, 18);
    for (const family of payload.families) {
        assert.ok(family.distribution === 'direct' || family.distribution === 'guide', family.family);
        if (family.distribution === 'guide') {
            assert.ok(family.official_url, `${family.family} 缺少官方地址`);
            assert.deepEqual(family.files, []);
        } else {
            assert.ok(family.files.length > 0, `${family.family} 缺少字面`);
            for (const file of family.files) {
                assert.match(file.sha256, /^[0-9a-f]{64}$/);
                assert.ok(file.size > 0);
            }
        }
    }
    assert.match(NODE_FILES, /tests\/frontend\/cn-font-preview\.test\.mjs/, 'node 测试须登记到 node-files.txt');
});

test('AC3 下载中只给确定性「下载中 · 体积」，不伪造百分比', () => {
    const runPreview = functionSource(FONTS, 'fontsRunPreview');
    assert.match(runPreview, /fontsMarkFaceState\(key, 'downloading'\)/, '下载开始必须写入 downloading 状态');
    assert.match(runPreview, /fontsSetPreviewDownloading\(key, face, true\)/, 'CTA 必须进入下载中态');
    assert.match(runPreview, /finally[\s\S]*?fontsSetPreviewDownloading\(key, face, false\)/, '成功/失败/取消都必须清理下载中态');
    assert.match(FONTS, /下载中 · \$\{fontsFormatMb\(face\?\.size\)\}/, '文案必须是「下载中 · 体积」');
    assert.doesNotMatch(FONTS, /下载中[^\n`]{0,40}%/, '不得出现百分比');
    assert.match(FONTS, /is-preview-downloading/, '必须使用约定的下载中类名');
    assert.match(CSS, /\.asset-fonts-preview-cta\.is-preview-downloading/, '缺少下载中样式');
    assert.match(functionSource(FONTS, 'fontsMarkFaceState'), /is-face-downloading/, '行状态须标记下载中');
    assert.match(functionSource(FONTS, 'fontsMarkFaceState'), /'下载中…'/, '详情状态须显示下载中文案');
});

test('AC2 guide 安装按钮的 data 属性必须真实插值', () => {
    assert.doesNotMatch(FONTS, /'<button[^']*data-fonts-install-family="\$\{/, '单引号字符串内不得出现未求值占位');
    const overlay = functionSource(FONTS, 'renderFontsDetailOverlay');
    assert.match(overlay, /data-fonts-install-family="\$\{escapeAttr\(family\.family_id\)\}" disabled aria-disabled="true"/, 'guide 分支须为模板字符串并插入真实 ID');
});

test('离页清理失败标记，重进字体库可重新自动预览', () => {
    assert.match(functionSource(FONTS, 'cancelFontsAsyncOperations'), /fontsPreviewFailed\.clear\(\)/, '离页必须清失败标记');
    assert.doesNotMatch(functionSource(FONTS, 'fontsReleaseAllFaces'), /fontsPreviewFailed\.clear\(\)/, '筛选重绘不得清失败标记，否则重试入口丢失');
});

test('本地/已缓存字面同步挂载，队列收尾按身份判定', () => {
    assert.match(
        FONTS,
        /if \(origin === 'local' \|\| face\.cached\) \{[\s\S]{0,160}?fontsAttachFace\(face, fontsFaceGeneration, ''\);/,
        '本地/已缓存字面不得排队等待远程并发'
    );
    assert.match(functionSource(FONTS, 'fontsPumpPreviewQueue'), /fontsPreviewActive\.get\(item\.key\) === item/, '收尾必须按 item 身份删除');
});

test('AC2/AC3 样式与数据标记齐备', () => {
    assert.match(CSS, /\.asset-fonts-preview-cta/, '缺少点击预览按钮样式');
    assert.match(CSS, /\.asset-fonts-badge\.is-guide/, '缺少官方获取徽标样式');
    assert.match(CSS, /\.asset-fonts-official-url/, '缺少官方地址只读样式');
    assert.match(FONTS, /data-fonts-distribution=/, '列表行须带分发级别标记');
});
