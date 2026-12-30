import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const IMPORT_RE = /^@import\s+url\(["']?(\.\/[^"')\s]+)["']?\);/gm;
const SHELL_FILES = new Set([
  'hardware-design-system.css',
  'asset-manager.css',
  'asset-vault.css',
  'workflow-workbench.css',
  'episode-pipeline.css',
]);

export function readCssAggregate(relOrAbsOrUrl, repoRoot = process.cwd(), seen = new Set()) {
  const input = relOrAbsOrUrl instanceof URL ? fileURLToPath(relOrAbsOrUrl) : String(relOrAbsOrUrl);
  const abs = path.isAbsolute(input) ? input : path.resolve(repoRoot, input);
  if (seen.has(abs)) return '';
  seen.add(abs);
  const raw = readFileSync(abs, 'utf8').replace(/\r\n/g, '\n');
  if (!SHELL_FILES.has(path.basename(abs))) return raw;
  const dir = path.dirname(abs);
  return raw.replace(IMPORT_RE, (full, target) => {
    const cleanTarget = target.split('?')[0];
    if (cleanTarget === './hardware-buttons.css') return full;
    const child = path.resolve(dir, cleanTarget);
    return readCssAggregate(child, repoRoot, seen);
  });
}