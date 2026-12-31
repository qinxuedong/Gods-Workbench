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
