/**
 * Copyright 2026 qinxuedong (Gods-Workbench Authors)
 * SPDX-License-Identifier: FSL-1.1-Apache-2.0
 */

import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SPLIT_SHELLS = new Set([
    'web/css/base/hardware-design-system.css',
    'web/css/pages/asset-manager.css',
    'web/css/pages/asset-vault.css',
    'web/css/pages/workflow-workbench.css',
    'web/css/pages/episode-pipeline.css',
]);

const LOCAL_IMPORT_RE = /^@import\s+url\((['"])((?:\.\/|\/static\/)[^'"]+)\1\)\s*;\s*$/gm;

/**
 * 递归聚合读取拆分后的薄入口 CSS 壳与其本地/静态子模块（不展开独立的 hardware-buttons.css）。
 * 非拆分壳文件原样返回，统一规范化为 LF。
 */
function expandImports(absPath, visited) {
    const raw = readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
    const baseDir = path.dirname(absPath);
    return raw.replace(LOCAL_IMPORT_RE, (full, _q, relTarget) => {
        const cleanTarget = relTarget.split('?')[0];
        if (cleanTarget === './hardware-buttons.css') {
            return full;
        }
        const targetAbs = cleanTarget.startsWith('/static/')
            ? path.resolve(REPO_ROOT, 'web', cleanTarget.slice('/static/'.length))
            : path.resolve(baseDir, cleanTarget);
        if (visited.has(targetAbs)) {
            return '';
        }
        visited.add(targetAbs);
        return expandImports(targetAbs, visited);
    });
}

export function readCssAggregate(repoRootOrUrl, relativePath) {
    let absPath;
    if (relativePath === undefined) {
        if (repoRootOrUrl instanceof URL) {
            absPath = fileURLToPath(repoRootOrUrl);
        } else {
            absPath = path.isAbsolute(repoRootOrUrl)
                ? repoRootOrUrl
                : path.resolve(REPO_ROOT, repoRootOrUrl);
        }
    } else {
        absPath = path.resolve(repoRootOrUrl, relativePath);
    }
    const normalized = path.relative(REPO_ROOT, absPath).replace(/\\/g, '/');
    if (!SPLIT_SHELLS.has(normalized)) {
        return readFileSync(absPath, 'utf8').replace(/\r\n/g, '\n');
    }
    const visited = new Set([path.resolve(absPath)]);
    return expandImports(absPath, visited);
}

/**
 * 将 CSS 块注释替换为等长空白（保留换行），防止正则误匹配注释内容或干扰花括号深度计数。
 */
function maskCssComments(css) {
    return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '));
}

/**
 * 从已定位的左花括号开始按深度配对查找对应右花括号，跳过字符串字面量与转义字符。
 */
function findMatchingBrace(searchable, openIdx) {
    let depth = 0;
    let quote = '';
    for (let i = openIdx; i < searchable.length; i += 1) {
        const ch = searchable[i];
        if (quote) {
            if (ch === '\\') {
                i += 1;
            } else if (ch === quote) {
                quote = '';
            }
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '{') {
            depth += 1;
        } else if (ch === '}') {
            depth -= 1;
            if (depth === 0) {
                return i;
            }
        }
    }
    return -1;
}

/**
 * 基于花括号深度配对遍历 CSS 中全部匹配块（支持缩进块、@layer 嵌套块与同名重复块）。
 */
export function extractCssBlocks(css, headerPattern) {
    const source = String(css || '');
    const searchable = maskCssComments(source);
    const regex = headerPattern instanceof RegExp
        ? new RegExp(
            headerPattern.source,
            headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`,
        )
        : new RegExp(String(headerPattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');

    const blocks = [];
    let match;
    while ((match = regex.exec(searchable)) !== null) {
        const matchEnd = match.index + match[0].length;
        let openIdx = match[0].endsWith('{') ? matchEnd - 1 : -1;
        if (openIdx < 0) {
            let cursor = matchEnd;
            while (cursor < searchable.length && /\s/.test(searchable[cursor])) {
                cursor += 1;
            }
            if (searchable[cursor] === '{') {
                openIdx = cursor;
            }
        }
        if (openIdx >= 0) {
            const closeIdx = findMatchingBrace(searchable, openIdx);
            if (closeIdx > openIdx) {
                blocks.push({
                    header: source.slice(match.index, openIdx).trim(),
                    body: source.slice(openIdx + 1, closeIdx),
                    full: source.slice(match.index, closeIdx + 1),
                    start: match.index,
                    end: closeIdx + 1,
                });
            }
        }
        if (regex.lastIndex <= match.index) {
            regex.lastIndex = match.index + 1;
        }
    }
    return blocks;
}

/**
 * 提取 CSS 中全部匹配指定条件的 @media 块，避免单次匹配漏掉后续同名媒体块。
 */
export function extractMediaBlocks(css, conditionPattern) {
    const allMedia = extractCssBlocks(css, /@media\b[^{]*\{/g);
    if (!conditionPattern) {
        return allMedia;
    }
    const matcher = conditionPattern instanceof RegExp
        ? conditionPattern
        : new RegExp(String(conditionPattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return allMedia.filter((block) => matcher.test(block.header));
}
