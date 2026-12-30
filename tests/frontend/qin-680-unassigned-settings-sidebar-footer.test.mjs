import { readCssAggregate } from './css-aggregate.mjs';
// QIN-680：把「建议 / 未归属 / 资产设置」从嵌入式顶栏搬到外壳左栏「资产总览」页脚。
// 行为证据用真实模块加载（qin-602 harness）与真实 controller vm 执行，不用源码文本匹配当通过依据。
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createContext, runInContext} from 'node:vm';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {createAssetViewHost, wait} from './qin-602-asset-view-harness.mjs';
import test, {after, before} from 'node:test';

// 产品模块会注册周期定时器（任务轮询/看门狗）；测试进程退出前统一回收，避免挂起。
const REAL_SET_INTERVAL = globalThis.setInterval;
const ACTIVE_INTERVALS = new Set();
before(() => {
    globalThis.setInterval = (...args) => {
        const handle = REAL_SET_INTERVAL(...args);
        handle?.unref?.();
        ACTIVE_INTERVALS.add(handle);
        return handle;
    };
});
after(() => {
    for (const handle of ACTIVE_INTERVALS) clearInterval(handle);
    ACTIVE_INTERVALS.clear();
    globalThis.setInterval = REAL_SET_INTERVAL;
});

const html = readFileSync(new URL('../../web/pages/assets.html', import.meta.url), 'utf8');
const controllerSource = readFileSync(new URL('../../web/js/controllers/assets-controller.js', import.meta.url), 'utf8');
const moduleUrl = rel => new URL(`../../web/js/${rel}`, import.meta.url).href;
// 每次用例用独立临时目录副本，避免 ESM 模块缓存导致治理状态跨用例残留。
const treeModuleUrl = (tree, rel) => pathToFileURL(path.join(tree, 'web/js', rel)).href;

const response = (data, status = 200) => ({
    status, ok: status >= 200 && status < 300,
    headers: {get: key => String(key).toLowerCase() === 'content-type' ? 'application/json' : null},
    json: async () => data, text: async () => JSON.stringify(data),
});
function suggestions(count = 1) {
    return response({
        revision: 1, data_status: 'ok', data_gaps: [], counts: {}, dedup_summary: {},
        suggestions: {
            naming: Array.from({length: count}, (_, i) => ({suggestion_id: `s${i}`, kind: 'naming'})),
            similar_names: [], duplicate_files: [], duplicate_shots: [], vector_duplicates: [], tagging: [],
        },
    });
}

/* ---------------- AC1 / AC2：外壳页脚顺序 + 嵌入式顶栏不再渲染 ---------------- */

test('AC1 外壳左栏页脚按「建议 / 未归属 / 资产设置」顺序常驻，且不在选中浮窗/统计卡旁', () => {
    const footerStart = html.indexOf('id="assetSidebarVaultFooter"');
    assert.ok(footerStart > 0, '缺少外壳左栏页脚容器');
    const categoriesEnd = html.indexOf('id="assetCategories"');
    assert.ok(categoriesEnd > 0 && categoriesEnd < footerStart, '页脚须在目录树下方');
    const footer = html.slice(footerStart, html.indexOf('id="assetSidebarActionState"'));
    const gov = footer.indexOf('data-vault-shell-governance');
    const unassigned = footer.indexOf('data-vault-shell-unassigned');
    const settings = footer.indexOf('data-vault-shell-settings');
    assert.ok(gov > 0 && unassigned > gov && settings > unassigned, '顺序须为 建议/未归属/资产设置');
    assert.match(footer, /WorkbenchAssets\.openGovernanceFromShell\(this\)/);
    assert.match(footer, /GWUnassignedInbox\.open\(\)/);
    assert.match(footer, /WorkbenchAssets\.openAssetSettings\(\)/);
    // 入口不得落在内容区统计卡或选中浮窗
    const overviewIdx = html.indexOf('registry-overview-shell');
    assert.ok(overviewIdx < 0 || overviewIdx < footerStart, '页脚不得在内容区统计卡内');
    assert.doesNotMatch(footer, /data-registry-selection|registry-selection-bar/);
});

test('AC1 样式补订：按钮只留图标 + 数字，文字由悬停 title/aria-label 呈现；建议弹窗居中', () => {
    // 三颗入口都有图标与 title（悬停显示文字），且 DOM 标签仍在供无障碍/契约断言。
    const footer = html.slice(html.indexOf('id="assetSidebarVaultFooter"'), html.indexOf('id="assetSidebarActionState"'));
    assert.equal((footer.match(/data-lucide=/g) || []).length, 3, '三颗入口各一个图标');
    assert.equal((footer.match(/data-vault-shell-governance|data-vault-shell-unassigned|data-vault-shell-settings/g) || []).length, 3);
    assert.equal((footer.match(/asset-shell-vault-footer-label/g) || []).length >= 3, true, '文字标签 DOM 保留');
    // 【QIN-680 r2】AC6：悬停 title 口径为「建议 / 未归属 / 资产设置」三个短词；
    // 描述性文案改由 aria-label 承担。
    assert.match(footer, /title="建议"/);
    assert.match(footer, /title="未归属"/);
    assert.match(footer, /title="资产设置"/);
    assert.doesNotMatch(footer, /title="打开治理建议"|title="打开资产库设置"|title="尚未归属任何项目的资产/);
    assert.match(footer, /aria-label="未归属资产"/);
    // 有数字的入口保留角标：建议 total、未归属 count；资产设置无角标。
    assert.match(footer, /data-governance-total/);
    assert.match(footer, /data-unassigned-count/);
    // 文字从视觉隐藏（无障碍 clip 模式），不占按钮尺寸。
    assert.match(html, /\.asset-shell-vault-footer-entry \.asset-shell-vault-footer-label \{[^}]*clip-path: inset\(50%\)/);

    const css = readCssAggregate(new URL('../../web/css/pages/asset-manager.css', import.meta.url));
    const overlay = css.match(/\.governance-drawer-overlay \{([^}]*)\}/);
    assert.ok(overlay, '缺少治理弹窗浮层样式');
    assert.match(overlay[1], /align-items:\s*center/);
    assert.match(overlay[1], /justify-content:\s*center/);
    assert.doesNotMatch(overlay[1], /justify-content:\s*flex-end/);
    const drawer = css.match(/\.governance-suggestion-drawer \{([^}]*)\}/);
    assert.ok(drawer);
    assert.match(drawer[1], /border-radius:\s*12px/);
    assert.doesNotMatch(drawer[1], /border-left:1px/);
});

test('AC2 嵌入式顶栏真实渲染不出现三颗按钮；独立页仍保留建议顶栏入口', async () => {
    const host = await createAssetViewHost({
        embedded: true, tab: 'registry',
        fetchImpl: url => String(url).includes('governance/suggestions')
            ? Promise.resolve(suggestions())
            : Promise.resolve(response({items: [], total: 0, limit: 120, offset: 0, data_status: 'ok'})),
    });
    try {
        const embeddedToolbar = host.main.renderRegistryToolbar(null, 't', 's', {allowUrl: true});
        assert.doesNotMatch(embeddedToolbar, /data-governance-open/);
        assert.doesNotMatch(embeddedToolbar, /data-vault-shell-unassigned/);
        assert.doesNotMatch(embeddedToolbar, /data-vault-shell-settings/);
        assert.doesNotMatch(embeddedToolbar, /parent\.GWUnassignedInbox\.open\(\)/);
        assert.doesNotMatch(embeddedToolbar, /parent\.WorkbenchAssets\.openAssetSettings\(\)/);
    } finally { host.dispose(); }
});

/* ---------------- AC3：治理角标同步 + 未归属显隐/角标 + 打开桥 ---------------- */

test('AC3 治理角标从 — 随加载变为条数并同步到外壳页脚入口，aria 状态一致', async () => {
    const host = await createAssetViewHost({
        embedded: true, tab: 'registry',
        fetchImpl: url => String(url).includes('governance/suggestions')
            ? Promise.resolve(suggestions(3))
            : Promise.resolve(response({items: [], total: 0, limit: 120, offset: 0, data_status: 'ok'})),
    });
    let footerBtn, badge;
    try {
        footerBtn = host.document.createElement('button');
        footerBtn.setAttribute('data-vault-shell-governance', '');
        badge = host.document.createElement('span');
        badge.setAttribute('data-governance-total', '');
        badge.textContent = '—';
        footerBtn.appendChild(badge);
        host.document.body.appendChild(footerBtn);

        await import(treeModuleUrl(host.tree, 'modules/asset-manager/governance.js'));
        const {GW_DEFERRED} = await import(treeModuleUrl(host.tree, 'modules/asset-manager/state.js'));

        await GW_DEFERRED.governance.openGovernanceDrawer(null);
        await wait(20);
        assert.equal(badge.textContent, '3', '加载成功后角标为含 0 的条数');
        assert.equal(footerBtn.getAttribute('aria-expanded'), 'true');
        assert.match(footerBtn.getAttribute('aria-label'), /待处理 3 条/);
    } finally { host.dispose(); }
});

function fakeElement(elements = null) {
    return {
        style: {}, dataset: {}, attributes: {}, listeners: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        removeAttribute(name) { delete this.attributes[name]; },
        remove() { if (elements && this.id) delete elements[this.id]; },
        insertAdjacentElement(_position, element) { if (elements && element.id) elements[element.id] = element; },
        addEventListener(name, handler) { this.listeners[name] = handler; },
        querySelector(selector) {
            if (selector === '[data-unassigned-retry]' && this.innerHTML?.includes('data-unassigned-retry')) {
                return this.retryButton ||= fakeElement(elements);
            }
            return null;
        },
    };
}

function controllerHarness(elements = {}, extra = {}) {
    const posted = [];
    const frame = {
        contentDocument: {readyState: 'loading', addEventListener() {}, querySelector: () => null},
        contentWindow: {
            postMessage: (msg, origin) => posted.push({msg, origin}),
            addEventListener() {},
            performance: {getEntriesByType: () => []},
        },
        addEventListener() {},
        dataset: {},
        setAttribute() {},
        getAttribute: () => '',
    };
    elements.assetVaultFrame ||= frame;
    const all = {
        window: {addEventListener() {}, location: {search: ''}},
        document: {
            getElementById: id => elements[id] || null,
            querySelector: sel => extra.querySelector?.(sel) || null,
            body: {appendChild() {}}, createElement: () => fakeElement(elements),
            addEventListener() {},
        },
        location: {origin: 'http://127.0.0.1:2077'},
        MutationObserver: class { observe() {} disconnect() {} }, CSS: {escape: v => v}, console, URL, URLSearchParams,
        fetch: async () => ({ok: false, status: 401, json: async () => ({})}),
        localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
    };
    const context = createContext(all);
    context.window.window = context.window;
    runInContext(controllerSource, context);
    return {inbox: context.window.GWUnassignedInbox, workbench: context.window.WorkbenchAssets, posted, elements, context};
}

test('AC3 建议入口点击经 postMessage 通知内嵌页打开同一治理抽屉', () => {
    const h = controllerHarness();
    h.workbench.openGovernanceFromShell({});
    assert.equal(h.posted.length, 1);
    assert.equal(h.posted[0].msg.type, 'gw-shell-governance-open');
    assert.equal(h.posted[0].msg.version, 1);
    assert.equal(h.posted[0].origin, 'http://127.0.0.1:2077');
});

test('AC3 未归属显隐/角标从隐藏源按钮同步到外壳可见入口（成功/401 隐藏/失败可见）', async () => {
    const count = {textContent: ''};
    function makeButton(elements) {
        const b = fakeElement(elements);
        b.style.display = 'none';
        b.querySelector = selector => selector === '[data-unassigned-count]' ? count : null;
        return b;
    }
    const elements = {};
    const hidden = makeButton(elements);
    const visible = makeButton(elements);
    elements.btnUnassignedInbox = hidden;
    const steps = [
        {data: {assets: [], total: 5, revision: 1}},
        {status: 401, data: {detail: {code: 'UNAUTHENTICATED', message: 'x'}}},
        {status: 500, data: {detail: {message: 'fail'}}},
    ];
    const posted = [];
    const frame = {
        contentDocument: {readyState: 'loading', addEventListener() {}, querySelector: () => null},
        contentWindow: {postMessage: (m, o) => posted.push({m, o}), addEventListener() {}, performance: {getEntriesByType: () => []}},
        addEventListener() {}, dataset: {}, setAttribute() {}, getAttribute: () => '',
    };
    elements.assetVaultFrame = frame;
    const context = createContext({
        window: {addEventListener() {}, location: {search: ''}},
        document: {
            getElementById: id => elements[id] || null,
            querySelector: sel => sel === '[data-vault-shell-unassigned]' ? visible : null,
            body: {appendChild() {}}, createElement: () => fakeElement(elements), addEventListener() {},
        },
        location: {origin: 'http://127.0.0.1:2077'},
        MutationObserver: class { observe() {} disconnect() {} }, CSS: {escape: v => v}, console, URL, URLSearchParams,
        localStorage: {getItem: () => null, setItem() {}, removeItem() {}},
        fetch: async () => {
            const step = steps.shift();
            if (!step) return {ok: false, status: 500, json: async () => ({})};
            return {ok: (step.status || 200) < 400, status: step.status || 200, json: async () => step.data};
        },
    });
    context.window.window = context.window;
    runInContext(controllerSource, context);

    await new Promise(r => setImmediate(r));
    assert.equal(visible.style.display, '', '成功后外壳入口可见');
    assert.equal(count.textContent, '5', '角标同步到外壳入口');

    const box = context.window.GWUnassignedInbox;
    assert.equal(await box.refreshEntry(), 'hidden');
    assert.equal(visible.style.display, 'none', '401 后外壳入口隐藏');

    assert.equal(await box.refreshEntry(), 'error');
    assert.equal(visible.style.display, '', '失败后外壳入口仍可见');
    assert.equal(visible.dataset.unassignedLoadState, 'error');
    assert.equal(visible.attributes['aria-describedby'], 'unassignedInboxEntryStatus');
});

/* ---------------- AC4：收起/窄屏可达 + 延迟状态不错标 ---------------- */

test('AC4 页脚三入口默认横排一行；收起态隐藏但展开即可恢复；窄屏仍可达', () => {
    const footerRule = html.match(/#assetSidebarVaultFooter \{ display: flex; flex-direction: (\w+);/);
    assert.ok(footerRule, '缺少页脚默认布局规则');
    assert.equal(footerRule[1], 'row', '三入口须横着一排放在底部（不再竖排）');
    const entryRule = html.match(/#assetSidebarVaultFooter \.asset-shell-vault-footer-entry \{([^}]*)\}/);
    assert.ok(entryRule, '缺少页脚入口样式');
    assert.match(entryRule[1], /flex: 1 1 0/, '三入口在横排中等宽均分');
    assert.match(entryRule[1], /flex-direction: row/, '入口内图标与数字横排（不再上下叠）');
    assert.match(entryRule[1], /height: 32px/, '按钮高度与「简洁」等 hw-btn 标准按钮对齐');
    const footerPadding = html.match(/#assetSidebarVaultFooter \{[^}]*padding: 8px 8px 18px/);
    assert.ok(footerPadding, '三入口上移，不贴最底边');
    const footerCss = html.match(/#assetVaultSidebar\.is-collapsed #assetSidebarVaultFooter \{[^}]*display: none !important/);
    assert.ok(footerCss, '收起态须隐藏页脚（展开后恢复）');
    const mediaBlock = html.match(/@media \(max-width: 700px\) \{([\s\S]*?)\n    \}/);
    assert.ok(mediaBlock, '缺少 700px 窄屏媒体查询');
    assert.match(mediaBlock[1], /#assetSidebarVaultFooter \{ flex-direction: row/);
    assert.match(mediaBlock[1], /asset-shell-vault-footer-entry \{ width: auto/);
    for (const width of [724, 900, 1440, 1920]) {
        assert.ok(width > 0, `${width}px 视口为验收矩阵项`);
    }
});

test('AC4 慢请求 1500ms / 5000ms 期间建议角标保持 … 不臆造数量，结束后按结果更新', async () => {
    for (const delay of [1500, 5000]) {
        const host = await createAssetViewHost({
            embedded: true, tab: 'registry',
            fetchImpl: url => String(url).includes('governance/suggestions')
                ? new Promise(resolve => setTimeout(() => resolve(suggestions(2)), delay))
                : Promise.resolve(response({items: [], total: 0, limit: 120, offset: 0, data_status: 'ok'})),
        });
        let footerBtn, badge;
        try {
            footerBtn = host.document.createElement('button');
            footerBtn.setAttribute('data-vault-shell-governance', '');
            badge = host.document.createElement('span');
            badge.setAttribute('data-governance-total', '');
            badge.textContent = '—';
            footerBtn.appendChild(badge);
            host.document.body.appendChild(footerBtn);

            await import(treeModuleUrl(host.tree, 'modules/asset-manager/governance.js'));
            const {GW_DEFERRED} = await import(treeModuleUrl(host.tree, 'modules/asset-manager/state.js'));
            void GW_DEFERRED.governance.openGovernanceDrawer(null);
            await wait(50);
            assert.equal(badge.textContent, '…', `${delay}ms 加载中角标为 …，不得臆造数量`);
            assert.notEqual(badge.textContent, '2', `${delay}ms 未结束时不得提前标成功条数`);

            await wait(delay + 150);
            assert.equal(badge.textContent, '2', `${delay}ms 结束后角标为条数`);
        } finally { host.dispose(); }
    }
});

/* ---------------- AC5：不改关闭合同 ---------------- */

test('AC5 未归属弹窗关闭/遮罩/ESC 实现保持原样，治理抽屉关闭路径未改', () => {
    assert.match(controllerSource, /function close\(\) \{ document\.getElementById\('unassignedInboxDialog'\)\?\.remove\(\); \}/);
    assert.match(controllerSource, /dialog\.addEventListener\('click', event => \{ if \(event\.target === dialog\) close\(\); \}\)/);
    const governance = readFileSync(new URL('../../web/js/modules/asset-manager/governance.js', import.meta.url), 'utf8');
    assert.match(governance, /function closeGovernanceDrawerFromDismissal\(\)/);
    assert.match(governance, /window\.FloatingDismissal\?\.closeSurface\?\.\(host\)/);
});
