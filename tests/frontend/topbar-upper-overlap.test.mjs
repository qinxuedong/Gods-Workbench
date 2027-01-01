// QIN-491 (GitHub #496): 顶栏上层机架中央状态位不得压在播控/时钟/排期组下方
// 回归门禁：右端组必须留在自身行内（行内右对齐），不得再用绝对定位脱离文档流；
// 否则中央状态位会滑到右端组底下，在同一位置叠出一层多余内容。
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {readCssAggregate} from './css-aggregate.mjs';

const css = readCssAggregate(new URL('../../web/css/base/hardware-design-system.css', import.meta.url));
const readPage = (name) => readFileSync(new URL(`../../web/pages/${name}`, import.meta.url), 'utf8');

/** 取出选择器命中的全部规则块文本（同一选择器可能有多段，逐段校验）。 */
const blocksOf = (source, selector) => {
  const blocks = [];
  let from = 0;
  for (;;) {
    const start = source.indexOf(selector, from);
    if (start < 0) break;
    const open = source.indexOf('{', start);
    const nextSelector = source.indexOf('}', start);
    // 只接受紧跟该选择器（中间不含 }）的规则块，避免跨规则误配。
    if (open >= 0 && (nextSelector < 0 || open < nextSelector)) {
      let depth = 0;
      for (let i = open; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            blocks.push(source.slice(open + 1, i));
            from = i;
            break;
          }
        }
      }
    }
    from = start + selector.length;
  }
  assert.ok(blocks.length > 0, `缺少选择器 ${selector}`);
  return blocks;
};

const upperRightBlocks = blocksOf(css, '.topbar-master-deck .master-deck-upper-right');
const upperBlocks = blocksOf(css, '.topbar-master-deck .master-deck-upper');

test('右端组留在自身行内，不再绝对定位脱离文档流', () => {
  const merged = upperRightBlocks.join('\n');
  assert.match(merged, /position:\s*static/, '右端组必须为 static，避免与中央状态位同位置叠层');
  assert.doesNotMatch(merged, /margin-left:\s*auto/, '右端组不再靠 margin-left:auto 抢占居中槽空隙，由 justify-between 贴右');
  assert.match(merged, /flex:\s*0 0 auto/, '右端组不得被压缩，必达控件须完整可见');
  for (const block of upperRightBlocks) {
    assert.doesNotMatch(block, /position:\s*absolute/, '右端组任何规则都不得再使用绝对定位');
    assert.doesNotMatch(block, /right:\s*8px/, '右端组任何规则都不得再贴绝对右偏移');
  }
});

test('上层机架保持相对定位且允许收缩，中央状态位按整行排布', () => {
  const merged = upperBlocks.join('\n');
  assert.match(merged, /position:\s*relative/, '上层机架须为相对定位容器');
  assert.match(merged, /min-width:\s*0/, '上层机架须允许收缩，不得撑出固定下限');
});

test('上层机架以更高特异度放开 max-content 下限，右端组不被挤进裁切区', () => {
  // `.topbar-master-deck > .flex { min-width:max-content }` 会让整行无法收缩；
  // 只写 `.master-deck-upper { min-width:0 }` 特异度不足，仍会被压回 max-content。
  assert.match(
    css,
    /\.topbar-master-deck\s*>\s*\.master-deck-upper\.flex\s*\{[^}]*min-width:\s*0/,
    '须用 `.topbar-master-deck > .master-deck-upper.flex` 覆盖 max-content 下限',
  );
});

test('中央状态位可收缩并省略文案，优先保全右端播控/时钟/排期', () => {
  const merged = blocksOf(css, '.topbar-master-deck .master-deck-upper > div:nth-child(2)').join('\n');
  assert.match(merged, /min-width:\s*0/, '中央状态位须允许收缩');
  assert.match(merged, /flex:\s*0 1 auto/, '中央状态位可收缩但不得抢占比邻空间');
  assert.match(merged, /overflow:\s*hidden/, '中央状态位须裁切溢出内容');
  assert.match(merged, /text-overflow:\s*ellipsis/, '中央状态位文案须以省略号收口');
  assert.match(merged, /flex:\s*0 0 auto/, '中央状态位内部按键不得被压缩');
});

test('1451–1600px 先收起 RAM 装饰表，播控按键仍可见', () => {
  assert.match(
    css,
    /@media\s*\(max-width:\s*1600px\)[\s\S]*?\.master-deck-upper-right\s*>\s*div:nth-of-type\(1\)[\s\S]*?display:\s*none/,
    '1451–1600px 须收起体积最大的 RAM 表，而不是收起播控组',
  );
  const headerMatch = /@media\s*\(max-width:\s*1600px\)\s*\{/.exec(css);
  assert.ok(headerMatch, '须存在 1600px 断点规则');
  let depth = 0;
  let end = -1;
  for (let i = headerMatch.index + headerMatch[0].length - 1; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  assert.ok(end > headerMatch.index, '1600px 断点规则花括号须完整闭合');
  const narrow = css.slice(headerMatch.index, end);
  assert.doesNotMatch(
    narrow,
    /nth-of-type\(2\)[\s\S]*?display:\s*none/,
    '1600px 断点不得收起播控组（nth-of-type(2)）',
  );
});

const ALL_TOPBAR_PAGES = [
  'index.html',
  'projects.html',
  'production.html',
  'agents.html',
  'storyboard.html',
  'assets.html',
  'collab.html',
  'workflow.html',
  'settings.html',
];

test('全站 9 页顶栏统一接入四件套语义类并保留播控/时钟/排期组', () => {
  for (const page of ALL_TOPBAR_PAGES) {
    const html = readPage(page);
    assert.match(html, /master-deck-upper(?!-)/, `${page} 须包含 .master-deck-upper 外层上层机架`);
    assert.match(html, /master-deck-upper-left/, `${page} 须包含 .master-deck-upper-left 左簇语义类`);
    assert.match(html, /gw-topbar-msg-slot/, `${page} 须包含 .gw-topbar-msg-slot 中心信息槽`);
    assert.match(html, /master-deck-upper-right/, `${page} 须包含 .master-deck-upper-right 右端组语义类`);
    assert.match(html, /id="masterDeckClock"/, `${page} 须保留顶栏时钟`);
    assert.match(html, /id="masterDeckDate"/, `${page} 须保留顶栏排期入口`);
    assert.match(html, /class="[^"]*hw-round-btn/, `${page} 须保留顶栏播控按键`);
  }
});

test('项目中心顶栏接入统一上层机架语义类', () => {
  const html = readPage('projects.html');
  assert.match(html, /master-deck-upper-right/, '项目中心统一使用右端组语义类');
  assert.match(html, /topbar-master-deck/, '项目中心仍使用固定顶栏');
});

test('窄屏收起规则保持生效（QIN-480 口径）', () => {
  assert.match(
    css,
    /@media\s*\(max-width:\s*1450px\)[\s\S]*?\.master-deck-upper-right\s*>\s*div:nth-of-type\(1\)[\s\S]*?display:\s*none/,
    '≤1450px 收起装饰组的既有规则不得被移除',
  );
});
