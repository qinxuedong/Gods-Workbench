import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const source = [        '../../web/js/modules/asset-manager/registry-events-structure.js', '../../web/js/modules/asset-manager/registry-filters-board.js', '../../web/js/modules/asset-manager/registry-directory-settings.js',
        '../../web/js/modules/asset-manager/registry-grid-group.js', '../../web/js/modules/asset-manager/registry-grid-query.js', '../../web/js/modules/asset-manager/registry-selection-board.js',
        '../../web/js/modules/asset-manager/registry-events-source.js', '../../web/js/modules/asset-manager/registry-filters-group.js', '../../web/js/modules/asset-manager/registry-grid-folder.js',
        '../../web/js/modules/asset-manager/registry-helpers.js', '../../web/js/modules/asset-manager/registry-filters-query.js', '../../web/js/modules/asset-manager/registry-filters-virtual.js',
        '../../web/js/modules/asset-manager/registry-filters-rack.js', '../../web/js/modules/asset-manager/registry-filters-structure.js', '../../web/js/modules/asset-manager/registry-filters.js',
        '../../web/js/modules/asset-manager/registry-grid-structure.js', '../../web/js/modules/asset-manager/registry-grid.js', '../../web/js/modules/asset-manager/registry-tree-board.js',
        '../../web/js/modules/asset-manager/registry-tree.js', '../../web/js/modules/asset-manager/registry-tree-folder.js', '../../web/js/modules/asset-manager/registry-filters-folder.js', '../../web/js/modules/asset-manager/settings.js', '../../web/js/modules/asset-manager/settings-data-location.js', '../../web/js/modules/asset-manager/settings-directory-browser.js', '../../web/js/modules/asset-manager/settings-index-jobs-render.js', '../../web/js/modules/asset-manager/settings-index-jobs.js', '../../web/js/modules/asset-manager/settings-preferences.js', '../../web/js/modules/asset-manager/settings-roots-actions.js', '../../web/js/modules/asset-manager/settings-roots-render.js', '../../web/js/modules/asset-manager/settings-roots.js', '../../web/js/modules/asset-manager/settings-state.js', '../../web/js/modules/asset-manager/settings-storage.js', '../../web/js/modules/asset-manager/settings-templates.js', '../../web/js/modules/asset-manager/settings-thumbnails-render.js', '../../web/js/modules/asset-manager/settings-thumbnails.js'].map((rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')).join('\n');
const styles = readFileSync(new URL('../../web/css/pages/directory-settings.css', import.meta.url), 'utf8');

test('directory settings expose persistent roots and mark environment roots read-only', () => {
    assert.match(source, /\/api\/storage-settings\/roots/);
    assert.match(source, /系统根（只读）/);
    assert.match(source, /data-storage-root-add/);
    assert.match(source, /data-storage-root-delete/);
});

test('directory settings require explicit user action to confirm a path alias', () => {
    assert.match(source, /data-storage-root-alias-confirm/);
    assert.match(source, /aliases\/confirm/);
    assert.match(source, /确认别名/);
    assert.match(source, /root\.active \? root\.aliasCandidates\.map/);
});

test('mount errors include server error codes and fit the directory settings layout', () => {
    assert.match(source, /error\.code \? `\$\{error\.code\}：`/);
    assert.match(styles, /\.allowed-root-error/);
    assert.match(styles, /\.allowed-root-status--offline/);
});
