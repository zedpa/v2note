import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const directories = ['scripts', 'tools/interaction-lab'];

function findScripts(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return findScripts(path);
    return entry.isFile() && /\.[cm]?js$/.test(entry.name) ? [path] : [];
  });
}

const files = directories.flatMap((directory) => findScripts(join(root, directory))).sort();
let failures = 0;
for (const file of files) {
  const { error, status } = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (status === 0) continue;
  console.error(`[syntax] Check failed for ${relative(root, file)}.`, error?.message ?? '');
  failures++;
}

console.log(`[syntax] Checked ${files.length} files with ${failures} failure(s).`);
process.exitCode = failures ? 1 : 0;
