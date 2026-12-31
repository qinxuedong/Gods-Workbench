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
 * QIN-591 返工：延后域网关的「真实模块入口 + 返回值契约」回归护栏。
 *
 * 审核提出的三类回归都不是源文本能否匹配的问题，而是运行时契约：
 *  1. 4 个模块漏导入分类 helper → 真实函数调用 ReferenceError；
 *  2. 6 处全选把 gwCall 返回的 Promise 当数组 → `.forEach is not a function`；
 *  3. 首屏仍在加载延后域 → AC1 未达成。
 * 本用例用真实源码驱动：注册面/调用面闭合、helper 导入闭合、网关排队顺序与返回值、
 * 以及「gwCall 结果不得当同步值使用」的静态护栏。
 */

import {test, after} from 'node:test';
import assert from 'node:assert/strict';
import {
    readFileSync, readdirSync, existsSync, writeFileSync, cpSync, mkdtempSync, realpathSync, rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {
    installHost as installAssetHost,
    makeProductTree as makeSplitTree,
    loadProduct as loadSplitProduct,
} from './asset-view-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const MODULE_ROOT = path.join(ROOT, 'web/js/modules');
const MAIN = path.join(MODULE_ROOT, 'asset-manager.js');
const PACKAGE_DIR = path.join(MODULE_ROOT, 'asset-manager');
const EMBED_HTML = path.join(ROOT, 'web/embeds/asset-manager.html');

const mainSource = readFileSync(MAIN, 'utf8');
// gwCall/gwLoad 调用面扫描覆盖主壳与其静态引入的全部真实深模块源码（仅读取文件路径拼接文本用于扫描，不在 vm 执行）。
const callScanSource = mainSource + '\n' + [...new Set(
    [...mainSource.matchAll(/from\s*'\.\/asset-manager\/([a-z-]+\.js)'/g)].map(match => match[1]),
)].map(name => readFileSync(path.join(PACKAGE_DIR, name), 'utf8')).join('\n');
const packageFiles = [
    path.join(PACKAGE_DIR, 'state.js'),
    ...['batch', 'canvas-bridge', 'coverflow-bridge', 'fonts', 'governance', 'inbox', 'legacy-pages',
        'lut', 'media-canvas', 'organize', 'preview', 'recycle', 'settings', 'tags', 'upload']
        .map(name => path.join(PACKAGE_DIR, `${name}.js`)),
];

/** 从 `open` 指向的 `{` 开始做括号配对，返回配对 `}` 的下标。 */
function matchBrace(source, open) {
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
        const ch = source[i];
        if (ch === '{') depth += 1;
        else if (ch === '}') {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    throw new Error('括号未配对');
}

/** 从 `open` 指向的 `(` 开始做括号配对，返回配对 `)` 的下标（找不到返回 -1）。 */
function matchParen(source, open) {
    let depth = 0;
    for (let i = open; i < source.length; i += 1) {
        const ch = source[i];
        if (ch === '(') depth += 1;
        else if (ch === ')') {
            depth -= 1;
            if (depth === 0) return i;
        }
    }
    return -1;
}

/** 取 `anchor` 之后第一个 `{...}` 块的内部文本。 */
function blockAfter(source, anchor) {
    const start = source.indexOf(anchor);
    assert.ok(start >= 0, `找不到锚点: ${anchor}`);
    const open = source.indexOf('{', start);
    const close = matchBrace(source, open);
    return source.slice(open + 1, close);
}

function loaderDomains() {
    const body = blockAfter(mainSource, 'const GW_DOMAIN_LOADERS = {');
    const out = new Map();
    for (const match of body.matchAll(/'([a-z-]+)':\s*\(\)\s*=>\s*import\('\.\/asset-manager\/([a-z-]+)\.js'\)/g)) {
        out.set(match[1], match[2]);
    }
    return out;
}

function registrationFace() {
    const face = new Map();
    for (const file of packageFiles) {
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(/GW_DEFERRED\[\s*'([^']+)'\s*\]\s*=\s*\{/g)) {
            const open = text.indexOf('{', match.index + match[0].length - 1);
            const close = matchBrace(text, open);
            const names = new Set();
            for (const line of text.slice(open + 1, close).split('\n')) {
                const name = line.trim().replace(/,$/, '');
                if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
            }
            face.set(match[1], names);
        }
    }
    return face;
}

test('QIN-591：15 个延后域都有真实模块文件，且注册面覆盖全部 gwCall/gwLoad 调用', () => {
    const domains = loaderDomains();
    assert.equal(domains.size, 15, `延后域数量应为 15，实际 ${domains.size}`);
    const face = registrationFace();

    for (const [domain, file] of domains) {
        const absolute = path.join(PACKAGE_DIR, `${file}.js`);
        assert.ok(existsSync(absolute), `延后域 ${domain} 的模块文件不存在: ${file}.js`);
        assert.ok(face.has(domain), `延后域 ${domain} 没有任何 GW_DEFERRED 注册块`);
    }

    // 调用面必须全部命中注册面：漏注册会在运行时报「未注册」，而不是构建期报错。
    const missing = [];
    for (const match of callScanSource.matchAll(/gwCall\(\s*'([a-z-]+)'\s*,\s*'([A-Za-z_$][\w$]*)'/g)) {
        const [, domain, fn] = match;
        const registered = face.get(domain);
        if (!registered) missing.push(`${domain}/${fn}（域未注册）`);
        else if (!registered.has(fn)) missing.push(`${domain}/${fn}`);
    }
    assert.deepEqual(missing, [], `调用面存在未注册函数: ${missing.join(', ')}`);

    for (const match of callScanSource.matchAll(/gwLoad\(\s*'([a-z-]+)'\s*\)/g)) {
        assert.ok(domains.has(match[1]), `gwLoad 使用了未声明的域: ${match[1]}`);
    }
});

test('QIN-591：引用分类 helper 的延后域必须从主文件导入同一实例', () => {
    const helpers = [
        'assetClassificationChips',
        'assetClassificationEntryGroup',
        'assetClassificationSearchText',
        'groupedAssetClassificationEntries',
        'parseAssetClassFilterKey',
    ];
    const offenders = [];
    for (const file of packageFiles) {
        const text = readFileSync(file, 'utf8');
        const importBlocks = [...text.matchAll(/import\s*\{([\s\S]*?)\}\s*from\s*'\.\.\/asset-manager\.js'/g)]
            .map(match => match[1]);
        const imported = new Set();
        for (const block of importBlocks) {
            for (const part of block.split(',')) {
                const name = part.trim().split(/\s+as\s+/)[0].trim();
                if (name) imported.add(name);
            }
        }
        for (const helper of helpers) {
            const used = new RegExp(`(^|[^\\w$.])${helper}\\s*\\(`, 'm').test(text);
            if (used && !imported.has(helper)) {
                offenders.push(`${path.basename(file)} 使用了 ${helper} 但没有从主文件导入`);
            }
        }
    }
    assert.deepEqual(offenders, [], offenders.join('; '));
});

/**
 * 取 `gwCall(...)` 之后**真正**紧跟的内容，允许外面再包一层或多层分组括号：
 * `(gwCall(...)).forEach` 与 `gwCall(...).forEach` 语义完全相同，只看自己的右括号会被
 * 括号形式绕过（第二轮审核的「括号形式去 await」变异正是这样 7/7 全绿的）。
 * 只剥分组括号；`foo(gwCall(...))` 这种调用括号前的标识符说明 `.forEach` 属于 `foo` 的
 * 返回值，必须原样返回、不能算成 gwCall 的误用。
 */
function restAfterGwCall(line, at, close) {
    let open = at;
    let cursor = close;
    for (let guard = 0; guard < 8; guard += 1) {
        const rest = line.slice(cursor + 1);
        if (!/^\s*\)/.test(rest)) return rest;
        let before = open - 1;
        while (before >= 0 && /\s/.test(line[before])) before -= 1;
        if (before < 0 || line[before] !== '(') return rest;
        if (before > 0 && /[\w$)\]]/.test(line[before - 1])) return rest;
        const outerClose = matchParen(line, before);
        if (outerClose < 0) return rest;
        open = before;
        cursor = outerClose;
    }
    return line.slice(cursor + 1);
}

const SYNC_VALUE_MEMBERS =
    /^\s*\.\s*(forEach|map|filter|find|findIndex|some|every|reduce|join|slice|length|at|indexOf)\b/;

/** 找出「把 gwCall 的 Promise 当数组/成员用」的行（含括号包裹形式）。 */
function scanSyncValueMisuse(source) {
    const offenders = [];
    source.split('\n').forEach((line, index) => {
        let from = 0;
        for (;;) {
            const at = line.indexOf('gwCall(', from);
            if (at < 0) break;
            from = at + 'gwCall('.length;
            const close = matchParen(line, at + 'gwCall('.length - 1);
            if (close < 0) continue;
            // `await gwCall(...)` / `(await gwCall(...))` 都是正确用法：结果已是真实值。
            if (/await\s+$/.test(line.slice(0, at))) continue;
            if (SYNC_VALUE_MEMBERS.test(restAfterGwCall(line, at, close))) {
                offenders.push(`asset-manager.js:${index + 1} ${line.trim().slice(0, 120)}`);
            }
        }
    });
    return offenders;
}

test('QIN-591：gwCall 结果不得当同步值使用（含括号包裹形式，全选把 Promise 当数组的回归）', () => {
    const offenders = scanSyncValueMisuse(callScanSource);
    assert.deepEqual(offenders, [], `gwCall 返回 Promise，不能直接取数组/成员：\n${offenders.join('\n')}`);

    // 护栏自检：括号形式与普通形式必须同样命中，正确写法不得误报。
    // 用 `\` 转义掉源码里的真实调用，避免本断言自己被上面的扫描捡走。
    const cases = [
        {code: "x = gwCall('a', 'b').forEach(item => item);", hit: true},
        {code: "x = (gwCall('a', 'b')).forEach(item => item);", hit: true},
        {code: "x = ((gwCall('a', 'b'))).forEach(item => item);", hit: true},
        {code: "x = (gwCall('a', 'b')).length;", hit: true},
        {code: "x = (await gwCall('a', 'b')).forEach(item => item);", hit: false},
        {code: "await gwCall('a', 'b');", hit: false},
        {code: "x = wrapper(gwCall('a', 'b')).forEach(item => item);", hit: false},
        {code: "if(gwCall('a', 'b').length > 1) go();", hit: true},
    ];
    for (const sample of cases) {
        const found = scanSyncValueMisuse(sample.code).length > 0;
        assert.equal(found, sample.hit, `护栏判定错误: ${sample.code}（期望 ${sample.hit ? '命中' : '不命中'}）`);
    }
});

const DEEP_MODULE_NAMES = [...new Set(
    [...mainSource.matchAll(/from\s*['"]\.\/asset-manager\/([a-z-]+\.js)['"]|import\s+['"]\.\/asset-manager\/([a-z-]+\.js)['"]/g)]
        .map(match => match[1] || match[2]),
)];

function findDeepModuleWith(fragment) {
    const hits = DEEP_MODULE_NAMES.filter(name => readFileSync(path.join(PACKAGE_DIR, name), 'utf8').includes(fragment));
    assert.equal(hits.length, 1, `应恰有 1 个深模块包含锚点 ${fragment}，实际：${hits.join(', ')}`);
    return hits[0];
}

function findDeepModuleDeclaring(declName) {
    const pattern = new RegExp(`\\blet\\b[^;]*\\b${declName}\\b`);
    const hits = DEEP_MODULE_NAMES.filter(name => pattern.test(readFileSync(path.join(PACKAGE_DIR, name), 'utf8')));
    assert.equal(hits.length, 1, `应恰有 1 个深模块声明 ${declName}，实际：${hits.join(', ')}`);
    return hits[0];
}

const SELECT_SET_MODULES = Object.fromEntries([
    'selectedLocalUploadIds', 'selectedCanvasAssetIds', 'selectedLocalIds',
    'selectedWorkflowIds', 'selectedAssetIds', 'selectedPromptIds',
].map(name => [name, findDeepModuleDeclaring(name)]));

async function importTreeModule(tree, relativeUnderModules) {
    return import(pathToFileURL(path.join(tree, 'web/js/modules', relativeUnderModules)).href);
}

function makeSelectEvent(attr) {
    const hit = {dataset: {}, closest() { return null; }};
    const target = {
        dataset: {},
        closest(selector) { return selector === attr ? hit : null; },
        getAttribute() { return null; },
    };
    return {type: 'click', target, preventDefault() {}, stopPropagation() {}};
}

test('QIN-591：6 处全选执行真实源码块后必须选中全部条目（去掉 await 必抛错）', async () => {
    const guards = [
        {attr: '[data-localup-select-all]', set: 'selectedLocalUploadIds', domain: 'upload', fn: 'localUploadItems'},
        {attr: '[data-canvas-asset-select-all]', set: 'selectedCanvasAssetIds', domain: 'canvas', fn: 'currentCanvasAssetItems'},
        {attr: '[data-local-select-all]', set: 'selectedLocalIds', domain: 'upload', fn: 'localItemsForFolder'},
        {attr: '[data-workflow-select-all]', set: 'selectedWorkflowIds', domain: 'organize', fn: 'currentWorkflowItems'},
        {attr: '[data-asset-select-all]', set: 'selectedAssetIds', domain: 'organize', fn: 'currentAssetItems'},
        {attr: '[data-prompt-select-all]', set: 'selectedPromptIds', domain: 'organize', fn: 'currentPromptItems'},
    ];
    const items = [{id: 'a'}, {id: 'b'}, {id: 'c'}];

    // 正向：真实 ESM 宿主中通过真实根事件委托 handleClick 触发真实全选分支，选中真实跨模块 Set。
    installAssetHost({fetchImpl: () => Promise.reject(new Error('gateway test host offline'))});
    const goodTree = makeSplitTree();
    const goodMain = await loadSplitProduct(goodTree);
    goodMain.openDeferredDomainGate();
    const goodBoard = await importTreeModule(goodTree, `asset-manager/${findDeepModuleWith('async function handleClick(event){')}`);
    const goodState = await importTreeModule(goodTree, 'asset-manager/state.js');
    const goodSetMods = {};
    for (const name of Object.keys(SELECT_SET_MODULES)) {
        goodSetMods[name] = await importTreeModule(goodTree, `asset-manager/${SELECT_SET_MODULES[name]}`);
    }

    for (const {attr, set, domain, fn} of guards) {
        const targetSet = goodSetMods[set][set];
        targetSet.clear();
        const domainHits = [];
        const fnHits = [];
        Object.setPrototypeOf(goodState.GW_DEFERRED, new Proxy({}, {
            get(t, prop) {
                domainHits.push(prop);
                return new Proxy({}, {
                    get(target, key) {
                        fnHits.push(key);
                        return () => Promise.resolve(items);
                    },
                });
            },
        }));
        try {
            await goodBoard.handleClick(makeSelectEvent(attr));
        } finally {
            Object.setPrototypeOf(goodState.GW_DEFERRED, Object.prototype);
        }
        assert.equal(domainHits[0], domain, `${attr} 应调用 ${domain} 域`);
        assert.equal(fnHits[0], fn, `${attr} 应调用 ${domain}/${fn}`);
        assert.equal(targetSet.size, items.length,
            `${attr} 点全选后必须选中 ${items.length} 项（gwCall 返回 Promise，漏 await 会静默选中 0）`);
        assert.deepEqual([...targetSet].sort(), ['a', 'b', 'c'], `${attr} 选中内容应精确等于返回条目的 id 集合`);
        assert.equal(targetSet.has(items[0].id), true, `${attr} 选中集合应包含第一个条目 id`);
        assert.equal(targetSet.has(items[1].id), true, `${attr} 选中集合应包含第二个条目 id`);
        assert.equal(targetSet.has(items[2].id), true, `${attr} 选中集合应包含第三个条目 id`);
        assert.ok(domainHits.length >= 1, `${attr} 全选分支应真实进入延后域网关`);
        assert.ok(fnHits.length >= 1, `${attr} 全选分支应真实调用域方法`);
        assert.ok(domainHits.includes(domain), `${attr} 域命中列表应包含目标域 ${domain}`);
        assert.ok(fnHits.includes(fn), `${attr} 方法命中列表应包含目标方法 ${fn}`);
        targetSet.clear();
    }

    // 反证：在临时产品树副本里仅去掉该真实分支源码中的 await（不改动仓库工作区），
    // 再用真实 ESM 加载并走同一真实事件委托入口：gwCall Promise 被当数组 forEach 必抛 TypeError。
    for (const {attr, set, domain, fn} of guards) {
        const modName = findDeepModuleWith(`closest?.('${attr}')`);
        const relHandler = `web/js/modules/asset-manager/${modName}`;
        const fileText = readFileSync(path.join(ROOT, relHandler), 'utf8');
        const body = blockAfter(fileText, `closest?.('${attr}')`);
        const stripped = body.replace(/\bawait\s+/g, '');
        assert.notEqual(stripped, body, `${attr} 分支里没有 await，全选仍在把 Promise 当数组`);

        const badTree = makeSplitTree({}, [{file: relHandler, from: `{${body}}`, to: `{${stripped}}`}]);
        installAssetHost({fetchImpl: () => Promise.reject(new Error('gateway test host offline'))});
        const badMain = await loadSplitProduct(badTree);
        badMain.openDeferredDomainGate();
        const badBoard = await importTreeModule(badTree, `asset-manager/${findDeepModuleWith('async function handleClick(event){')}`);
        const badState = await importTreeModule(badTree, 'asset-manager/state.js');
        const badSetMod = await importTreeModule(badTree, SELECT_SET_MODULES[set] ? `asset-manager/${SELECT_SET_MODULES[set]}` : '');
        badState.GW_DEFERRED[domain] = {[fn]: () => Promise.resolve(items)};

        await assert.rejects(async () => { await badBoard.handleClick(makeSelectEvent(attr)); }, err => {
            assert.equal(err && err.name, 'TypeError',
                `${attr} 去掉 await 后应抛 TypeError，实际 ${err && err.name}: ${err && err.message}`);
            return true;
        });
        assert.equal(badSetMod[set].size, 0, `${attr} 去掉 await 后不应选中任何条目`);
        assert.deepEqual([...badSetMod[set]], [], `${attr} 反证副本选中集合展开后应为空数组`);
        assert.ok(badSetMod[set] instanceof Set, `${attr} 反证副本导出的选中状态必须是 Set 实例`);
        assert.ok(badState.GW_DEFERRED[domain] !== undefined, `${attr} 反证网关域句柄应已显式注入`);
        assert.equal(Object.keys(badState.GW_DEFERRED).includes(domain), true, `${attr} 反证域句柄键名应存在于 GW_DEFERRED`);
    }
});

test('QIN-591：入口 URL 不带查询串（否则与域内 import 形成两个 ESM 实例）', () => {
    const html = readFileSync(EMBED_HTML, 'utf8');
    const entry = html.match(/<script[^>]+type="module"[^>]+src="([^"]*\/modules\/asset-manager\.js[^"]*)"/);
    assert.ok(entry, '入口没有引用 asset-manager.js');
    assert.equal(entry[1].includes('?'), false, `入口不得带查询串: ${entry[1]}`);
    for (const file of packageFiles) {
        const text = readFileSync(file, 'utf8');
        assert.equal(/from\s*'\.\.\/asset-manager\.js\?/.test(text), false,
            `${path.basename(file)} 从带查询串的 URL 导入主文件`);
    }
});

async function makeRealGateway() {
    installAssetHost({fetchImpl: () => Promise.reject(new Error('gateway test host offline'))});
    const tree = makeSplitTree();
    const main = await loadSplitProduct(tree);
    const gateMod = await importTreeModule(tree, 'asset-manager/domain-gate.js');
    const stateMod = await importTreeModule(tree, 'asset-manager/state.js');
    const sandbox = {GW_DEFERRED: stateMod.GW_DEFERRED, GW_DOMAIN_LOADERS: {}};
    const gateway = {
        gwCall: gateMod.gwCall,
        gwLoad: gateMod.gwLoad,
        openDeferredDomainGate: gateMod.openDeferredDomainGate,
        deferredDomainsGateOpen: gateMod.deferredDomainsGateOpen,
    };
    return {
        sandbox,
        gateway,
        applyLoaders() { gateMod.configureDomainGate(sandbox.GW_DOMAIN_LOADERS); },
    };
}

/** 真实 ESM 启动夹具：真实 DOMContentLoaded 入口 + 真实 loadAll + 真实 trackRegistryBootstrapSettled。
 * 仅用受控 fetch 挂起首屏资产列表响应，并接管全局计时器（驱动 15s 兜底与双 rAF），不改任何产品函数。 */
async function loadBootSandbox() {
    const timers = [];
    const order = [];
    let rejectList = null;
    const host = installAssetHost({
        fetchImpl: (url, init) => {
            const clean = String(url).split('?')[0];
            if (clean.endsWith('/api/asset-registry/assets') && String(init?.method || 'GET').toUpperCase() === 'GET' && !rejectList) {
                return new Promise((resolve, reject) => { rejectList = reject; });
            }
            return Promise.resolve({
                status: 200,
                ok: true,
                headers: {get() { return 'application/json'; }},
                json: async () => ({items: [], total: 0, libraries: [], ok: true}),
                text: async () => '{"items":[],"total":0,"libraries":[],"ok":true}',
            });
        },
    });

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    let fakeIntervalSeq = 0;
    const fakeIntervalIds = new Set();
    globalThis.setTimeout = (callback, delay = 0, ...rest) => {
        const entry = {callback: () => callback(...rest), delay: Number(delay) || 0, id: timers.length + 1};
        timers.push(entry);
        return entry.id;
    };
    globalThis.clearTimeout = id => {
        const idx = timers.findIndex(item => item.id === id);
        if (idx >= 0) timers.splice(idx, 1);
    };
    globalThis.setInterval = () => {
        fakeIntervalSeq += 1;
        const token = {id: fakeIntervalSeq, unref() {}};
        fakeIntervalIds.add(token);
        return token;
    };
    globalThis.clearInterval = token => { fakeIntervalIds.delete(token); };

    const restoreTimerOverride = () => {
        globalThis.setTimeout = origSetTimeout;
        globalThis.clearTimeout = origClearTimeout;
        globalThis.setInterval = origSetInterval;
        globalThis.clearInterval = origClearInterval;
    };

    try {
        const tree = makeSplitTree();
        const main = await loadSplitProduct(tree);
        const gateMod = await importTreeModule(tree, 'asset-manager/domain-gate.js');
        const stateMod = await importTreeModule(tree, 'asset-manager/state.js');
        gateMod.configureDomainGate({
            governance: () => {
                order.push('load:governance');
                stateMod.GW_DEFERRED.governance = {loadGovernanceSuggestions() { order.push('call:governance'); }};
                return Promise.resolve();
            },
            organize: () => {
                order.push('load:organize');
                stateMod.GW_DEFERRED.organize = {
                    activateAssetBoard(id) { order.push(`call:activate:${id}`); return `board:${id}`; },
                };
                return Promise.resolve();
            },
        });

        host.document.dispatchEvent({type: 'DOMContentLoaded'});

        return {
            sandbox: {GW_DEFERRED: stateMod.GW_DEFERRED, GW_DOMAIN_LOADERS: {}},
            order,
            api: {
                gwCall: gateMod.gwCall,
                gwLoad: gateMod.gwLoad,
                isRegistryBootstrapPending: main.isRegistryBootstrapPending,
                deferredDomainsGateOpen: gateMod.deferredDomainsGateOpen,
            },
            run() {},
            settleList() { if (rejectList) { const fn = rejectList; rejectList = null; fn(new Error('fixture list settled')); } },
            async drain() {
                for (let i = 0; i < 8; i += 1) await new Promise(resolve => setImmediate(resolve));
            },
            flushFrames() {
                for (let round = 0; round < 12; round += 1) {
                    const due = timers.filter(item => item.delay === 0);
                    if (!due.length) return;
                    for (const item of due) {
                        const idx = timers.indexOf(item);
                        if (idx >= 0) timers.splice(idx, 1);
                        item.callback();
                    }
                }
            },
            advance(ms) {
                const due = timers.filter(item => item.delay > 0 && item.delay <= ms);
                for (const item of due) {
                    const idx = timers.indexOf(item);
                    if (idx >= 0) timers.splice(idx, 1);
                    item.callback();
                }
            },
            restoreTimerOverride,
        };
    } catch (err) {
        restoreTimerOverride();
        throw err;
    }
}

test('QIN-591：真实启动入口在列表仍在途时不得开闸（15s 兜底也不例外），落地后按序放行', async () => {
    const harness = await loadBootSandbox();
    const {order, api} = harness;
    const drain = () => harness.drain();

    const origConsoleError = console.error;
    console.error = () => {};
    try {
        await drain();

        // ① 列表在途：闸门必须关，一个延后域都不许加载。
        assert.equal(api.deferredDomainsGateOpen(), false, '列表在途时闸门必须关闭');
        assert.deepEqual(order, [], '列表在途时不得加载任何延后域');

        // ② 首屏期用户调用进入队列：仍然不得触发 import。
        const queued = api.gwCall('organize', 'activateAssetBoard', 'canvas-assets');
        const queuedSecond = api.gwCall('organize', 'activateAssetBoard', 'second-board');
        await drain();
        assert.deepEqual(order, [], '排队中的调用不得提前加载域');

        // ③ 15s 兜底不得在列表仍在途时放行（16s 慢列表下 15s 开闸 = AC1 回归）。
        harness.advance(15000);
        await drain();
        assert.equal(api.isRegistryBootstrapPending(), true, '夹具应保持列表在途');
        assert.equal(api.deferredDomainsGateOpen(), false, '列表仍在途时 15s 兜底不得开闸');
        assert.deepEqual(order, [], '列表仍在途时 15s 兜底不得加载延后域');

        // ④ 列表真实落地 → 双 rAF → 开闸 → 严格 FIFO 放行并返回真实值。
        harness.settleList();
        await drain();
        harness.flushFrames();
        await drain();
        assert.equal(api.deferredDomainsGateOpen(), true, '列表落地后必须开闸');
        assert.equal(await queued, 'board:canvas-assets', '排队调用必须拿到域函数的真实返回值');
        assert.equal(await queuedSecond, 'board:second-board', '后续排队调用必须拿到真实返回值');
        assert.deepEqual(order, ['load:organize', 'call:activate:canvas-assets', 'call:activate:second-board'],
            '放行顺序必须是入队顺序');
    } finally {
        harness.restoreTimerOverride();
        console.error = origConsoleError;
    }
});

test('QIN-591：域函数同步抛错必须以 reject 返回，不得同步抛出（网关返回值契约）', async () => {
    const {sandbox, gateway, applyLoaders} = await makeRealGateway();
    sandbox.GW_DEFERRED.alpha = {boom() { throw new Error('sync-boom'); }};
    gateway.openDeferredDomainGate();

    let syncThrown = null;
    let request;
    try {
        request = gateway.gwCall('alpha', 'boom');
    } catch (err) {
        syncThrown = err;
    }
    assert.equal(syncThrown, null, `gwCall 不得同步抛出: ${syncThrown && syncThrown.message}`);
    assert.equal(typeof request.then, 'function', 'gwCall 必须返回 Promise');
    await assert.rejects(() => request, /sync-boom/);

    // loader 自己同步抛错同样要变成 reject，而不是把异常抛给调用方。
    sandbox.GW_DOMAIN_LOADERS.beta = () => { throw new Error('loader-boom'); };
    applyLoaders();
    await assert.rejects(() => gateway.gwCall('beta', 'anything'), /loader-boom/);
});

test('QIN-591：闸门关闭时 gwCall 不加载延后域，放行后严格按入队顺序返回真实返回值', async () => {
    const {sandbox, gateway, applyLoaders} = await makeRealGateway();
    const order = [];
    sandbox.GW_DOMAIN_LOADERS.alpha = () => {
        order.push('load:alpha');
        sandbox.GW_DEFERRED.alpha = {
            ping(value) {
                order.push(`ping:${value}`);
                return `pong:${value}`;
            },
        };
        return Promise.resolve();
    };
    applyLoaders();

    const first = gateway.gwCall('alpha', 'ping', 'a');
    const second = gateway.gwCall('alpha', 'ping', 'b');
    assert.equal(typeof first.then, 'function', 'gwCall 必须返回 Promise');
    assert.equal(gateway.deferredDomainsGateOpen(), false);
    assert.deepEqual(order, [], '闸门关闭时不得加载任何延后域');

    gateway.openDeferredDomainGate();
    assert.equal(await first, 'pong:a');
    assert.equal(await second, 'pong:b');
    assert.deepEqual(order, ['load:alpha', 'ping:a', 'ping:b'],
        '同一域的排队调用必须按入队顺序执行（先 clear 后 schedule 不能被倒序）');
});

test('QIN-591：gwLoad 闸门关闭时排队，放行后返回注册面（而不是 module namespace）', async () => {
    const {sandbox, gateway, applyLoaders} = await makeRealGateway();
    sandbox.GW_DOMAIN_LOADERS.beta = () => {
        sandbox.GW_DEFERRED.beta = {render() { return 'beta-rendered'; }};
        return Promise.resolve();
    };
    applyLoaders();
    const pending = gateway.gwLoad('beta');
    assert.equal(sandbox.GW_DEFERRED.beta, undefined);
    gateway.openDeferredDomainGate();
    const face = await pending;
    assert.equal(typeof face.render, 'function');
    assert.equal(face.render(), 'beta-rendered');
});

test('QIN-591：未知域与未注册函数必须 reject，不能静默返回 undefined', async () => {
    const {sandbox, gateway, applyLoaders} = await makeRealGateway();
    sandbox.GW_DOMAIN_LOADERS.gamma = () => {
        sandbox.GW_DEFERRED.gamma = {known() { return 1; }};
        return Promise.resolve();
    };
    applyLoaders();
    gateway.openDeferredDomainGate();
    await assert.rejects(() => gateway.gwCall('delta', 'anything'), /未知域|未注册/);
    await assert.rejects(() => gateway.gwCall('gamma', 'missing'), /未注册/);
    assert.equal(await gateway.gwCall('gamma', 'known'), 1);
});

/* ───────────── AC5：真实 ESM 加载（不是源码切片，也不是替代加载器） ─────────────
 *
 * 上一轮的用例全部基于「源码切片 + vm」或「文本正则」：删掉主文件 export 块里的一行
 * 分类 helper，10 项仍全绿，而浏览器真实加载会立刻抛
 *     SyntaxError: The requested module '../asset-manager.js'
 *     does not provide an export named 'assetClassificationEntryGroup'
 * 下面两条用例改用 Node 原生 ESM 加载器加载**逐字节复制**的产品模块树：
 *   · 产品目录没有 package.json，浏览器靠 <script type="module"> 判定 ESM，
 *     Node 需要显式声明 —— 复制树里补一份 {"type":"module"} 只影响模块类型判定，
 *     不修改任何产品源码（复制后仍可逐字节比对）。
 *   · 用例 11 证明「当前 head 真实加载正常」；用例 12 是自检：逐个删掉导出行，
 *     真实加载必须失败，从而证明这条护栏确实能捕获 AC5 的回归。
 */

const CLASSIFICATION_HELPERS = [
    'assetClassificationChips',
    'assetClassificationEntryGroup',
    'assetClassificationSearchText',
    'groupedAssetClassificationEntries',
    'parseAssetClassFilterKey',
];

/** 域模块（含其拆分后的同域子模块）从主文件真实 import 的符号集合（读 import 声明，不是猜调用）。 */
function mainImportsOf(file) {
    const base = file.endsWith('.js') ? file.slice(0, -3) : file;
    const files = readdirSync(PACKAGE_DIR)
        .filter(entry => entry === `${base}.js` || entry.startsWith(`${base}-`) && entry.endsWith('.js'))
        .sort();
    const names = new Set();
    for (const entry of files) {
        const text = readFileSync(path.join(PACKAGE_DIR, entry), 'utf8');
        for (const match of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*'\.\.\/asset-manager\.js'/g)) {
            for (const raw of match[1].split(',')) {
                const name = raw.replace(/\/\*[\s\S]*?\*\//g, '').trim();
                if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
            }
        }
    }
    return names;
}

/** 只为让模块顶层求值跑通的元素桩：不模拟任何交互。 */
function stubElement() {
    return {
        nodeType: 1,
        tagName: 'DIV',
        style: {},
        dataset: {},
        children: [],
        childNodes: [],
        attributes: [],
        innerHTML: '',
        textContent: '',
        value: '',
        checked: false,
        hidden: false,
        disabled: false,
        scrollTop: 0,
        scrollLeft: 0,
        scrollHeight: 800,
        clientWidth: 1200,
        clientHeight: 800,
        offsetWidth: 1200,
        offsetHeight: 800,
        classList: {add() {}, remove() {}, toggle() {}, contains() { return false; }},
        addEventListener() {},
        removeEventListener() {},
        appendChild(child) { this.children.push(child); return child; },
        insertBefore(child) { this.children.push(child); return child; },
        removeChild() {},
        remove() {},
        append() {},
        prepend() {},
        replaceWith() {},
        querySelector() { return stubElement(); },
        querySelectorAll() { return []; },
        getAttribute() { return null; },
        setAttribute() {},
        removeAttribute() {},
        hasAttribute() { return false; },
        closest() { return null; },
        contains() { return false; },
        matches() { return false; },
        focus() {},
        blur() {},
        click() {},
        select() {},
        setSelectionRange() {},
        insertAdjacentHTML() {},
        scrollIntoView() {},
        getBoundingClientRect() {
            return {top: 0, left: 0, right: 1200, bottom: 800, width: 1200, height: 800, x: 0, y: 0};
        },
        animate() { return {finished: Promise.resolve(), cancel() {}}; },
        cloneNode() { return stubElement(); },
        getContext() { return null; },
        toDataURL() { return 'data:,'; },
    };
}

/** 安装最小浏览器宿主；返回卸载函数（用例结束后恢复 globalThis）。 */
function installDomStub() {
    const saved = new Map();
    const put = (key, value) => {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {configurable: true, writable: true, value});
    };
    const media = {matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}};
    const storage = {getItem() { return null; }, setItem() {}, removeItem() {}, clear() {}, key() { return null; }, length: 0};
    const doc = {
        readyState: 'complete',
        documentElement: stubElement(),
        head: stubElement(),
        body: stubElement(),
        getElementById() { return stubElement(); },
        querySelector() { return stubElement(); },
        querySelectorAll() { return []; },
        createElement() { return stubElement(); },
        createDocumentFragment() { return stubElement(); },
        createTextNode() { return stubElement(); },
        addEventListener() {},
        removeEventListener() {},
        dispatchEvent() { return true; },
        contains() { return false; },
        cookie: '',
        visibilityState: 'visible',
        hidden: false,
        activeElement: null,
        execCommand() { return true; },
        fonts: {ready: Promise.resolve(), addEventListener() {}},
        adoptedStyleSheets: [],
    };

    put('document', doc);
    put('localStorage', storage);
    put('sessionStorage', storage);
    put('location', {
        search: '',
        href: 'http://127.0.0.1:2097/static/pages/assets.html',
        pathname: '/static/pages/assets.html',
        origin: 'http://127.0.0.1:2097',
        hash: '',
        host: '127.0.0.1:2097',
        protocol: 'http:',
        assign() {},
        replace() {},
        reload() {},
    });
    put('matchMedia', () => media);
    put('requestAnimationFrame', callback => setTimeout(() => callback(Date.now()), 0));
    put('cancelAnimationFrame', id => clearTimeout(id));
    put('requestIdleCallback', callback => setTimeout(() => callback({didTimeout: false, timeRemaining: () => 0}), 0));
    put('cancelIdleCallback', id => clearTimeout(id));
    put('navigator', {userAgent: 'node', clipboard: {writeText: async () => {}, readText: async () => ''}});
    put('window', globalThis);
    put('parent', globalThis);
    put('top', globalThis);
    put('self', globalThis);
    put('addEventListener', () => {});
    put('removeEventListener', () => {});
    put('dispatchEvent', () => true);
    put('isSecureContext', false);
    put('getComputedStyle', () => ({getPropertyValue() { return ''; }}));
    put('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
    put('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    put('MutationObserver', class { observe() {} disconnect() {} takeRecords() { return []; } });
    put('Event', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
    put('CustomEvent', class { constructor(type, init) { this.type = type; Object.assign(this, init); } });
    put('DOMParser', class { parseFromString() { return doc; } });

    return () => {
        for (const [key, descriptor] of saved) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else delete globalThis[key];
        }
    };
}

const ESM_TREES = [];
let uninstallDomStub = null;

function ensureDomStub() {
    if (!uninstallDomStub) uninstallDomStub = installDomStub();
}

/** 复制产品模块树到临时目录（补 module 类型声明），返回临时根。 */
function makeProductTree() {
    const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'gw-qin591-esm-')));
    cpSync(path.join(ROOT, 'web', 'js'), path.join(root, 'web', 'js'), {recursive: true});
    writeFileSync(path.join(root, 'package.json'), '{"type": "module"}\n', 'utf8');
    ESM_TREES.push(root);
    return root;
}

function dropTree(root) {
    const index = ESM_TREES.indexOf(root);
    if (index >= 0) ESM_TREES.splice(index, 1);
    try {
        rmSync(root, {recursive: true, force: true});
    } catch (_) {
        // Windows 上偶发句柄未释放；临时目录由系统回收，不影响断言。
    }
}

after(() => {
    for (const root of ESM_TREES.splice(0)) {
        try {
            rmSync(root, {recursive: true, force: true});
        } catch (_) {}
    }
    if (uninstallDomStub) {
        uninstallDomStub();
        uninstallDomStub = null;
    }
});

test('QIN-591：真实 ESM 加载 15 个延后域与主文件，导出面必须闭合（AC5）', async () => {
    ensureDomStub();
    const root = makeProductTree();
    // 临时树必须是产品源码的逐字节副本：补的 package.json 只落在临时根，不在 web/js 里。
    assert.equal(
        readFileSync(path.join(root, 'web', 'js', 'modules', 'asset-manager.js'), 'utf8'),
        mainSource,
        '临时模块树与仓库源码不一致，真实加载结论无效',
    );
    const domains = loaderDomains();
    assert.equal(domains.size, 15, `延后域数量应为 15，实际 ${domains.size}`);

    const loaded = [];
    for (const [domain, file] of domains) {
        const absolute = path.join(root, 'web', 'js', 'modules', 'asset-manager', `${file}.js`);
        assert.ok(existsSync(absolute), `延后域 ${domain} 的模块文件不存在: ${file}.js`);
        // 真实加载：解析 → 实例化（链接期即校验导出名）→ 求值。任何一环失败都会抛。
        await import(pathToFileURL(absolute).href);
        loaded.push(domain);
    }
    assert.equal(loaded.length, 15, `15 个延后域必须全部真实加载成功，实际 ${loaded.join(',')}`);

    const mainUrl = pathToFileURL(path.join(root, 'web', 'js', 'modules', 'asset-manager.js')).href;
    const main = await import(mainUrl);
    for (const name of CLASSIFICATION_HELPERS) {
        assert.equal(typeof main[name], 'function', `主文件没有导出分类 helper: ${name}`);
    }

    // 从页面真实入口加载：HTML 里那条不带查询串的 module script 就是主文件本身。
    // 断言它与域内 `from '../asset-manager.js'` 解析到同一个模块实例（双实例是 QIN-591 的根因）。
    const html = readFileSync(EMBED_HTML, 'utf8');
    const moduleSrcs = [...html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)].map(match => match[1]);
    assert.ok(moduleSrcs.length > 0, '入口 HTML 里没有 type="module" 的脚本');
    const entrySrc = moduleSrcs.find(src => /\/modules\/asset-manager\.js$/.test(src));
    assert.ok(entrySrc, `入口 HTML 里找不到主模块脚本，实际: ${moduleSrcs.join(', ')}`);
    assert.ok(entrySrc.startsWith('/static/'), `主入口不在 /static/ 下: ${entrySrc}`);
    const entryFile = path.join(root, 'web', entrySrc.replace(/^\/static\//, ''));
    assert.ok(existsSync(entryFile), `入口脚本在模块树里不存在: ${entrySrc}`);
    const entryNamespace = await import(pathToFileURL(entryFile).href);
    assert.equal(entryNamespace, main, '页面入口与域内相对 import 必须解析到同一个模块实例');

    // 域模块真实 import 的每个主文件符号都必须存在。链接成功已隐含这一点，
    // 这里显式列出来，失败时能直接看出是哪个域请求了哪个符号。
    const missing = [];
    for (const [, file] of domains) {
        for (const name of mainImportsOf(file)) {
            if (!(name in main)) missing.push(`${file}.js ← ${name}`);
        }
    }
    assert.deepEqual(missing, [], `域模块请求了主文件没有的导出：\n${missing.join('\n')}`);
});

test('QIN-591：删掉主文件任一分类 helper 导出，真实模块加载必须立即失败（护栏自检）', async () => {
    ensureDomStub();
    const domains = [...loaderDomains().values()];

    for (const name of CLASSIFICATION_HELPERS) {
        const consumers = domains.filter(file => mainImportsOf(file).has(name));
        assert.ok(consumers.length > 0, `${name} 没有任何延后域消费，这条护栏已失效`);

        const root = makeProductTree();
        try {
            const mainFile = path.join(root, 'web', 'js', 'modules', 'asset-manager.js');
            const source = readFileSync(mainFile, 'utf8');
            const cut = source.indexOf('\nexport {');
            assert.ok(cut > 0, '主文件里找不到 export 块');
            const block = source.slice(cut);
            const line = `\n    ${name},`;
            assert.ok(block.includes(line), `export 块里没有「${name},」这一行，护栏需要同步更新`);
            writeFileSync(mainFile, source.slice(0, cut) + block.replace(line, ''), 'utf8');

            // 只加载一个消费域：ESM 在实例化阶段就会因缺导出抛错，不会执行任何模块体。
            const target = pathToFileURL(
                path.join(root, 'web', 'js', 'modules', 'asset-manager', `${consumers[0]}.js`),
            ).href;
            await assert.rejects(
                () => import(target),
                error => {
                    assert.equal(error.name, 'SyntaxError', `${name}: 期望 SyntaxError，实际 ${error.name}`);
                    assert.match(String(error.message), /does not provide an export named/);
                    assert.ok(String(error.message).includes(`'${name}'`), `错误信息没有点名 ${name}`);
                    return true;
                },
                `删掉 ${name} 的导出后，真实加载 ${consumers[0]}.js 仍然成功`,
            );
        } finally {
            dropTree(root);
        }
    }
});
