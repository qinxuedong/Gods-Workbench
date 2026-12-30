import { readCssAggregate } from './css-aggregate.mjs';
/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 *
 * Licensed under the Functional Source License, Version 1.1, Apache 2.0
 * Future License (the "License"); you may not use this file except in
 * compliance with the License. You may obtain a copy of the License at
 *     https://fsl.software/
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * QIN-622 / GitHub #753：统一顶栏消息栏高度并水平居中，空闲 15 秒后收起、新消息再展开。
 *
 * 行为证据（GW-DoD-v1）：
 * - 真实 import 产品主模块 workbench-shell.js，驱动 createEngine / bind / measureWidths；
 * - 剧集制片基准布局（1440×900 Chromium）实测高度：42px（含边框与内边距）；
 * - 覆盖 AC1～AC11：高度统一、相对顶栏居中与窄屏退让、14000/16000/30000ms 空闲边界、
 *   1500/5000/16000/30000ms 进行中不收起、收起/展开途中新消息代际获胜、4s+跑马灯协调、
 *   三页切项目箭头独立、收起无空条无幽灵热区、prefers-reduced-motion 直接切态。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    cpSync, mkdtempSync, realpathSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const read = rel => String(rel).endsWith('.css') ? readCssAggregate(path.join(ROOT, rel)) : readFileSync(path.join(ROOT, rel), 'utf8');

const PRODUCTION_MEASURED_HEIGHT_PX = 42;
const PAGES = ['assets', 'index', 'projects', 'production',
    'workflow', 'collab', 'agents', 'settings', 'storyboard'];
const ARROWLESS = ['assets', 'index', 'projects', 'agents', 'collab', 'settings', 'storyboard'];
const SWITCH_PAGES = ['production', 'workflow'];

let TREE = null;
function loadShellBus() {
    if (!TREE) {
        TREE = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gw-qin622-shell-')));
        cpSync(path.join(ROOT, 'web', 'js'), path.join(TREE, 'web', 'js'), {recursive: true});
        writeFileSync(path.join(TREE, 'package.json'), '{"type":"module"}\n', 'utf8');
        const noop = () => {};
        const doc = {
            readyState: 'loading',
            addEventListener: noop,
            removeEventListener: noop,
            querySelector: () => null,
            querySelectorAll: () => [],
            body: {appendChild: noop},
            createElement: () => ({setAttribute: noop, appendChild: noop}),
        };
        globalThis.window = globalThis;
        globalThis.document = doc;
        globalThis.location = {href: 'https://example.invalid/static/pages/index.html', pathname: '/static/pages/index.html'};
        globalThis.localStorage = {getItem: () => null, setItem: noop, removeItem: noop};
        globalThis.addEventListener = noop;
        globalThis.innerWidth = 1440;
    }
    return import(pathToFileURL(path.join(TREE, 'web/js/core/workbench-shell.js')).href)
        .then(() => globalThis.GWTopbarStatus);
}

test.after(() => {
    if (TREE) { try { rmSync(TREE, {recursive: true, force: true}); } catch (_) {} }
});

/** 可控高精度虚拟时钟，用于精确验证 14000 / 16000 / 30000ms 及毫秒级动画边界。 */
function createVirtualClock() {
    let nowMs = 1_000_000;
    let nextId = 1;
    const queue = new Map();
    return {
        now: () => nowMs,
        timers: {
            setTimeout(fn, ms) {
                const id = nextId++;
                queue.set(id, {id, at: nowMs + Math.max(0, Number(ms) || 0), fn});
                return id;
            },
            clearTimeout(id) {
                queue.delete(id);
            },
        },
        advanceBy(ms) {
            const target = nowMs + ms;
            while (true) {
                let earliest = null;
                for (const item of queue.values()) {
                    if (item.at <= target && (!earliest || item.at < earliest.at || (item.at === earliest.at && item.id < earliest.id))) {
                        earliest = item;
                    }
                }
                if (!earliest) break;
                queue.delete(earliest.id);
                nowMs = earliest.at;
                earliest.fn();
            }
            nowMs = target;
        },
        pendingCount: () => queue.size,
    };
}

function makeMockElement({className = '', rect = null, clientWidth = 180, scrollWidth = 80, attrs = {}} = {}) {
    const classes = new Set(String(className).split(/\s+/).filter(Boolean));
    const attrMap = new Map(Object.entries(attrs));
    const styleMap = {};
    return {
        nodeType: 1,
        children: [],
        parentElement: null,
        clientWidth,
        scrollWidth,
        textContent: '',
        dataset: {},
        style: {
            ...styleMap,
            setProperty(k, v) { styleMap[k] = v; },
            removeProperty(k) { delete styleMap[k]; },
            getPropertyValue(k) { return styleMap[k] || ''; },
        },
        classList: {
            add: (...names) => names.forEach(n => classes.add(n)),
            remove: (...names) => names.forEach(n => classes.delete(n)),
            toggle: (n, force) => {
                if (force === undefined) {
                    if (classes.has(n)) classes.delete(n); else classes.add(n);
                    return classes.has(n);
                }
                if (force) classes.add(n); else classes.delete(n);
                return Boolean(force);
            },
            contains: n => classes.has(n),
        },
        setAttribute(k, v) { attrMap.set(k, String(v)); },
        getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
        hasAttribute(k) { return attrMap.has(k); },
        removeAttribute(k) { attrMap.delete(k); },
        getBoundingClientRect: () => rect || {left: 0, right: 0, width: 0, top: 0, bottom: 0, height: 42},
        closest(sel) {
            let cur = this;
            while (cur) {
                if (sel.startsWith('.') && cur.classList?.contains(sel.slice(1))) return cur;
                cur = cur.parentElement;
            }
            return null;
        },
        querySelector(sel) {
            if (sel === '[data-gw-topbar-runner]') return this._runner || null;
            return null;
        },
    };
}

function buildTopbarDom({headerWidth = 1440, leftRight = 420, rightLeft = 1040, project = false, barWidth = 312} = {}) {
    const header = makeMockElement({
        className: 'topbar-master-deck',
        rect: {left: 0, right: headerWidth, width: headerWidth, top: 0, bottom: 116, height: 116},
    });
    const upper = makeMockElement({
        className: 'master-deck-upper flex',
        rect: {left: 0, right: headerWidth, width: headerWidth, top: 0, bottom: 52, height: 52},
    });
    upper.parentElement = header;
    const leftCluster = makeMockElement({
        className: 'master-deck-upper-left',
        rect: {left: 16, right: leftRight, width: leftRight - 16, top: 4, bottom: 52, height: 48},
    });
    leftCluster.parentElement = upper;
    const slot = makeMockElement({
        className: 'gw-topbar-msg-slot',
        rect: {left: leftRight + 8, right: leftRight + 320, width: 312, top: 6, bottom: 48, height: 42},
        attrs: project ? {'data-gw-topbar-project-slot': ''} : {},
    });
    slot.parentElement = upper;
    const bar = makeMockElement({
        className: 'gw-topbar-msg-bar',
        rect: {left: leftRight + 8, right: leftRight + barWidth, width: barWidth, top: 6, bottom: 48, height: 42},
    });
    bar.parentElement = slot;
    const runner = makeMockElement({clientWidth: 80, scrollWidth: 80});
    const statusNode = makeMockElement({
        clientWidth: 160,
        scrollWidth: 80,
        attrs: {'role': 'status', 'data-gw-idle-text': '准备就绪'},
    });
    statusNode._runner = runner;
    statusNode.parentElement = bar;
    const rightCluster = makeMockElement({
        className: 'master-deck-upper-right',
        rect: {left: rightLeft, right: headerWidth - 16, width: (headerWidth - 16) - rightLeft, top: 4, bottom: 52, height: 48},
    });
    rightCluster.parentElement = upper;
    upper.children = [leftCluster, slot, rightCluster];
    const doc = {
        querySelector(sel) {
            if (sel === '.gw-topbar-msg-slot') return slot;
            if (sel === '.topbar-master-deck') return header;
            if (sel === '.topbar-master-deck .master-deck-upper') return upper;
            return null;
        },
        querySelectorAll(sel) {
            if (sel === '[data-gw-topbar-status]') return [statusNode];
            return [];
        },
    };
    return {doc, header, upper, slot, bar, statusNode};
}

test('AC1 基准高度实测常量为 42px，CSS 锁定展开态高度且深浅主题一致', async () => {
    const bus = await loadShellBus();
    assert.equal(bus.CONSTANTS.BASE_HEIGHT_PX, PRODUCTION_MEASURED_HEIGHT_PX,
        '产品模块必须记录剧集制片基准布局实测高度 42px');
    const css = read('web/css/base/hardware-design-system.css');
    assert.match(css, /--gw-topbar-msg-height:\s*42px/, 'CSS 必须声明实测 42px 基准高度变量');
    assert.match(css, /\.gw-topbar-msg-bar\s*\{[\s\S]{0,400}?height:\s*var\(--gw-topbar-msg-height,\s*42px\)/,
        '十页消息栏展开态高度必须统一绑定至 42px 基准');
    for (const page of PAGES) {
        const html = read(`web/pages/${page}.html`);
        assert.match(html, /gw-topbar-msg-bar/, `${page} 必须使用统一消息栏类`);
    }
});

test('AC2 相对整个顶栏水平居中：不对称左右仪表下宽屏居中，724 窄屏自动退让不重叠', async () => {
    const bus = await loadShellBus();
    // 模拟首页不对称仪表（左簇到 420，右簇从 960 开始）在 1440px 下居中
    const wideDom = buildTopbarDom({headerWidth: 1440, leftRight: 420, rightLeft: 960});
    globalThis.document = wideDom.doc;
    globalThis.innerWidth = 1440;
    bus.bind(wideDom.doc);
    assert.equal(wideDom.slot.classList.contains('is-centered'), true,
        '1440px 对称空隙足够时应启用 is-centered 相对顶栏水平居中');
    const wideMeasure = bus.measureWidths(wideDom.bar, wideDom.doc);
    assert.equal(wideMeasure.centered, true);
    assert.ok(wideMeasure.symAvailable >= 258, '对称可用宽应不小于最短宽度 258px');

    // 模拟 900px 同排右簇仍在 header 可视区内（leftRight=525, rightLeft=628, rightRight=876 <= 900）：
    // 真实可用空隙仅 ~95px < 258，必须判定 wide=false 并启用 is-narrow，绝不得把 gapRight 放大为 safeRight 导致压住左右仪表。
    const midDom = buildTopbarDom({headerWidth: 900, leftRight: 525, rightLeft: 628});
    globalThis.document = midDom.doc;
    globalThis.innerWidth = 900;
    bus.bind(midDom.doc);
    const midMeasure = bus.measureWidths(midDom.bar, midDom.doc);
    assert.equal(midMeasure.centered, false, '900px 对称空隙不足时不得强行居中');
    assert.equal(midMeasure.wide, false, '900px 右簇同排可见且真实空隙 < 258px 时必须判定为非宽屏');
    assert.ok(midMeasure.available <= 105 && midMeasure.available >= 80,
        `900px 可用宽度应基于真实 right.left 计得（实得 ${midMeasure.available}）`);
    assert.equal(midDom.bar.classList.contains('is-narrow'), true,
        '900px 可用宽度 < 258px 时必须为 bar 添加 is-narrow，防止 min-width: 258px 遮挡左右仪表');

    // 宽屏短文案未溢出时不误触发 is-compact，确保当前项目名与页名可见
    const shortStatusDom = buildTopbarDom({headerWidth: 1440, leftRight: 525, rightLeft: 1056});
    shortStatusDom.statusNode.clientWidth = 48;
    shortStatusDom.statusNode._runner.scrollWidth = 48;
    globalThis.document = shortStatusDom.doc;
    globalThis.innerWidth = 1440;
    bus.bind(shortStatusDom.doc);
    assert.equal(shortStatusDom.bar.classList.contains('is-compact'), false,
        '宽屏短文案未溢出时不得误触发 is-compact 隐藏页名/当前项目名');

    // 右簇左缘仍在顶栏内、右缘已溢出：必须用右簇左缘，不得退回 safeRight 把 258px 栏盖上去。
    const partialDom = buildTopbarDom({headerWidth: 900, leftRight: 525.59, rightLeft: 533.59});
    partialDom.upper.children[2].getBoundingClientRect = () => ({left: 533.59, right: 1100, width: 566.41, top: 4, bottom: 52, height: 48});
    globalThis.document = partialDom.doc;
    globalThis.innerWidth = 900;
    bus.bind(partialDom.doc);
    const partialMeasure = bus.measureWidths(partialDom.bar, partialDom.doc);
    assert.equal(partialMeasure.rightFits, true, '右簇左缘在顶栏内时不得把它当成已经离开');
    assert.equal(partialMeasure.wide, false, '真实空隙只有几个像素时不得判定为宽屏');
    assert.ok(partialMeasure.available < 40, `可用宽度应停在右簇左缘之前（实得 ${partialMeasure.available}）`);
    assert.equal(partialDom.bar.classList.contains('is-narrow'), true,
        '900px 工作流/资产页这种右簇溢出时必须启用 is-narrow');
    assert.notEqual(partialDom.bar.style.minWidth, '258px');

    // QIN-820 R1 必改 1：1440px 下左簇较宽（如 agents 含徽章 leftRight=687.88）但内缺口 >= 96 时，
    // 仍须主动触发 is-topbar-starved 令可退让徽章先收起，并在同一次同步测量内重测落入居中锁宽态。
    const deadZoneDom = buildTopbarDom({headerWidth: 1440, leftRight: 687.88, rightLeft: 1120});
    deadZoneDom.upper.children[0].getBoundingClientRect = () => {
        const right = deadZoneDom.header.classList.contains('is-topbar-starved') ? 545 : 687.88;
        return {left: 16, right, width: right - 16, top: 4, bottom: 52, height: 48};
    };
    globalThis.document = deadZoneDom.doc;
    globalThis.innerWidth = 1440;
    bus.bind(deadZoneDom.doc);
    assert.equal(deadZoneDom.header.classList.contains('is-topbar-starved'), true,
        '1440px 左簇过宽阻断居中且内缺口 >= 96 时必须触发 is-topbar-starved 退让');
    assert.equal(deadZoneDom.slot.classList.contains('is-centered'), true,
        '退让重测后必须在当次同步测量内直接落入 is-centered');
    const widthIdle = deadZoneDom.bar.style.width;
    assert.ok(widthIdle && widthIdle.endsWith('px'), '居中态必须锁定 bar.style.width');
    bus.announce('短提示', {phase: 'done', tone: 'info'});
    const widthShort = deadZoneDom.bar.style.width;
    bus.announce('这是一段用于验证宽屏居中锁宽不会随长文案伸缩的超级长状态提示文案', {phase: 'done', tone: 'warning'});
    const widthLong = deadZoneDom.bar.style.width;
    assert.equal(widthShort, widthIdle, '短文案下 bar 锁定宽度不得变化');
    assert.equal(widthLong, widthIdle, '长文案下 bar 锁定宽度不得随文本伸缩');
    bus.clear();

    // 右簇整体移出顶栏右缘时，才回退 safeRight，避免消息栏跟着跑出 header。
    const narrowDom = buildTopbarDom({headerWidth: 724, leftRight: 513, rightLeft: 800});
    narrowDom.upper.children[2].getBoundingClientRect = () => ({left: 800, right: 1048, width: 248, top: 4, bottom: 52, height: 48});
    globalThis.document = narrowDom.doc;
    globalThis.innerWidth = 724;
    bus.bind(narrowDom.doc);
    assert.equal(narrowDom.slot.classList.contains('is-centered'), false,
        '724px 窄屏不得强行居中导致与左右仪表重叠');
    assert.equal(narrowDom.bar.classList.contains('is-narrow'), true,
        '724px 窄屏应启用 is-narrow 退让态');
    assert.ok(bus.measureWidths(narrowDom.bar, narrowDom.doc).available >= 180,
        '724px 右簇已整体移出可视右缘时应回退 safeRight，保证消息栏有足够可视宽');
});

function boxesOverlap(a, b) {
    return a.left < b.right - 0.5 && b.left < a.right - 0.5;
}

function assertProjectBarGeometry(geo, {center, clusterLeft, clusterRight, page}) {
    assert.ok(geo.barWidth >= 258, `${page} 宽屏消息栏不得低于 258px，实得 ${geo.barWidth}`);
    assert.ok(Math.abs(geo.barLeft + geo.barWidth / 2 - center) < 0.6,
        `${page} 消息栏中心应落在顶栏中心 ${center}`);
    assert.ok(geo.barLeft >= clusterLeft + 8 - 0.6 && geo.barRight <= clusterRight - 8 + 0.6,
        `${page} 消息栏不得进入左右簇`);
    assert.ok(geo.titleWidth >= 48, `${page} 项目标题可辨宽度不足，实得 ${geo.titleWidth}`);
    const {bar, title, prev, next} = geo.boxes;
    for (const [name, box] of [['title', title], ['prev', prev], ['next', next]]) {
        assert.equal(boxesOverlap(bar, box), false, `${page} 消息栏与${name}重叠`);
        assert.ok(box.right - box.left > 0.5, `${page} ${name} 宽度应大于 0`);
        assert.ok(box.left >= geo.slotLeft - 0.6 && box.right <= geo.slotRight + 0.6,
            `${page} ${name} 不得越出左右簇之间的空隙`);
    }
    assert.equal(boxesOverlap(title, prev), false, `${page} 标题与左箭头重叠`);
    assert.equal(boxesOverlap(title, next), false, `${page} 标题与右箭头重叠`);
    assert.equal(geo.columns.includes('50%'), false, `${page} 不得再把消息栏列锁成 50%`);
}

test('AC10/AC12 项目槽两页统一为居中单胶囊，项目标题进胶囊内且对称切项按钮不重叠', async () => {
    const css = read('web/css/base/hardware-design-system.css');
    assert.equal(css.includes('minmax(0, 50%)'), false, '居中槽不得再把中间列限制为 50%');
    assert.equal(css.includes('min(var(--gw-topbar-min-width, 258px), 100%)'), false,
        '项目栏最小宽度不得再被 100% 轨道截断');
    assert.equal(css.includes('is-title-trailing'), false, 'QIN-820 已取消标题外置右侧补位机制');
    for (const page of SWITCH_PAGES) {
        const html = read(`web/pages/${page}.html`);
        assert.match(html, /data-gw-topbar-project-slot/, `${page} 必须走项目槽布局`);
        const barAt = html.indexOf('gw-topbar-msg-bar');
        const titleMatch = html.match(/data-gw-topbar-project(?![-\w])/);
        assert.ok(barAt >= 0 && titleMatch && titleMatch.index > barAt, `${page} 项目标题必须统一内置于 .gw-topbar-msg-bar 内`);
    }

    const bus = await loadShellBus();
    const wideSide = buildTopbarDom({
        headerWidth: 1440, leftRight: 525.23, rightLeft: 1055.64, project: true, barWidth: 312,
    });
    globalThis.document = wideSide.doc;
    globalThis.innerWidth = 1440;
    const measure = bus.measureWidths(wideSide.bar, wideSide.doc);
    assert.equal(measure.centered, true, '1440px 下项目槽对称净空足够时应相对顶栏水平居中');
    assert.ok(measure.symAvailable - 80 >= 258, `项目槽胶囊预算不得低于 258px，实得 ${measure.symAvailable - 80}`);
    bus.bind(wideSide.doc);
    assert.equal(wideSide.slot.classList.contains('is-centered'), true);
    assert.equal(wideSide.slot.classList.contains('is-title-trailing'), false);
    assert.ok(Number.parseFloat(wideSide.bar.style.width) >= 258);
});

test('AC3/AC5 QIN-820 常驻展开（移除 15s 自动收起），空闲与进行中均保持展开不跳动', async () => {
    const bus = await loadShellBus();
    const clock = createVirtualClock();
    const events = [];
    const engine = bus.createEngine({
        render: s => events.push(s),
        now: clock.now,
        timers: clock.timers,
        prefersReducedMotion: false,
    });

    // 14000 / 16000 / 30000ms 空闲均保持常驻展开且文字可见
    for (const step of [14000, 2000, 14000]) {
        clock.advanceBy(step);
        const snap = engine.snapshot();
        assert.equal(snap.collapseState, 'expanded', 'QIN-820 顶栏中心槽必须常驻展开，不得 15s 自动收起');
        assert.equal(snap.textVisible, true, '常驻展开态文字须持续可见');
    }

    // AC5：进行中操作在 1500 / 5000 / 16000 / 30000ms 均不得收起或回空闲
    engine.announce('正在生成镜头资产…', {phase: 'progress'});
    for (const step of [1500, 3500, 11000, 14000]) {
        clock.advanceBy(step);
        const snap = engine.snapshot();
        assert.equal(snap.phase, 'progress');
        assert.equal(snap.collapseState, 'expanded', '进行中操作无论多久均不得自动收起');
        assert.equal(snap.textVisible, true);
        assert.equal(snap.text, '正在生成镜头资产…');
    }
});

test('AC4 连续新消息到达：立即取消旧计时，常驻展开直接更新文案，最新代际获胜', async () => {
    const bus = await loadShellBus();
    const clock = createVirtualClock();
    const engine = bus.createEngine({
        render: () => {},
        now: clock.now,
        timers: clock.timers,
        prefersReducedMotion: false,
    });

    const gen1 = engine.announce('正在校验素材…', {phase: 'progress'});
    let snap = engine.snapshot();
    assert.equal(snap.collapseState, 'expanded');
    assert.equal(snap.textVisible, true);

    clock.advanceBy(100);
    const gen2 = engine.announce('已切换为最新任务', {phase: 'progress'});
    assert.ok(gen2 > gen1);
    snap = engine.snapshot();
    assert.equal(snap.text, '已切换为最新任务');
    assert.equal(snap.collapseState, 'expanded');
    assert.equal(snap.textVisible, true);
    assert.equal(engine.settle(gen1, '迟到旧任务完成'), false, '旧代际 settle 必须被拒绝');
    assert.equal(engine.snapshot().text, '已切换为最新任务');
});

test('AC6 完成提示与跑马灯协调：等 4s 且等跑马灯滚完才回空闲，回空闲后仍常驻展开', async () => {
    const bus = await loadShellBus();
    const clock = createVirtualClock();
    const engine = bus.createEngine({
        render: () => {},
        now: clock.now,
        timers: clock.timers,
        prefersReducedMotion: false,
    });

    engine.announce('这是一条超长提示文案用于验证跑马灯周期结束后才回空闲', {
        phase: 'done',
        scrolling: true,
        scrollEndAt: clock.now() + 6500,
    });

    // 4200ms 时：TTL 已过但跑马灯尚未滚完（6500ms），不得提前回空闲
    clock.advanceBy(4200);
    assert.equal(engine.snapshot().phase, 'done');
    assert.equal(engine.snapshot().collapseState, 'expanded');

    // 6500ms 时：跑马灯完整周期结束，回到空闲且继续常驻展开
    clock.advanceBy(2300);
    assert.equal(engine.snapshot().phase, 'idle');
    assert.equal(engine.snapshot().collapseState, 'expanded');

    clock.advanceBy(20000);
    assert.equal(engine.snapshot().collapseState, 'expanded');
    assert.equal(engine.snapshot().textVisible, true);
});

test('AC7 三页切项目箭头位于消息栏胶囊外侧，收起时独立可见可点；其余七页无空箭头', () => {
    for (const page of SWITCH_PAGES) {
        const html = read(`web/pages/${page}.html`);
        const slotIdx = html.indexOf('gw-topbar-msg-slot');
        const barIdx = html.indexOf('gw-topbar-msg-bar');
        const prevIdx = html.indexOf('prevProject()');
        const nextIdx = html.indexOf('nextProject()');
        assert.ok(slotIdx >= 0 && barIdx > slotIdx, `${page} 必须存在 slot 与 bar`);
        assert.ok(prevIdx > slotIdx && prevIdx < barIdx,
            `${page} 左切项目箭头必须独立位于 .gw-topbar-msg-bar 外侧之前`);
        assert.ok(nextIdx > barIdx,
            `${page} 右切项目箭头必须独立位于 .gw-topbar-msg-bar 外侧之后`);
    }
    for (const page of ARROWLESS) {
        const html = read(`web/pages/${page}.html`);
        assert.doesNotMatch(html, /prevProject\(\)|nextProject\(\)/, `${page} 不得加回空箭头`);
    }
});

test('AC8/AC9/AC11 常驻展开无 collapsed 规则、prefers-reduced-motion 尊重系统偏好、clear 立即回空闲', async () => {
    const bus = await loadShellBus();
    const clock = createVirtualClock();
    const dom = buildTopbarDom({headerWidth: 1440, leftRight: 420, rightLeft: 960});
    globalThis.document = dom.doc;
    const engine = bus.createEngine({
        render: state => {
            dom.bar.dataset.gwTopbarCollapse = state.collapseState;
            dom.bar.dataset.gwTopbarTextVisible = state.textVisible ? '1' : '0';
        },
        now: clock.now,
        timers: clock.timers,
        prefersReducedMotion: true,
    });

    clock.advanceBy(15000);
    assert.equal(engine.snapshot().collapseState, 'expanded');

    engine.announce('直接切态消息', {phase: 'progress'});
    assert.equal(engine.snapshot().collapseState, 'expanded');
    assert.equal(engine.snapshot().textVisible, true);
    assert.equal(dom.bar.dataset.gwTopbarCollapse, 'expanded');

    engine.clear();
    assert.equal(engine.snapshot().phase, 'idle');
    assert.equal(engine.snapshot().collapseState, 'expanded');

    const css = read('web/css/base/hardware-design-system.css');
    assert.doesNotMatch(css, /is-bar-collapsed/, 'QIN-820 已移除 15s 自动收起折叠类');
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, '须保留 prefers-reduced-motion 降动效规则');
    assert.doesNotMatch(read('web/pages/settings.html'), /减少动态效果/, '不得恢复已删除的减少动态效果开关');
});
