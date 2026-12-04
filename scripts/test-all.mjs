import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');

export function* repositoryFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== '.git' && entry.name !== 'node_modules') yield* repositoryFiles(file);
    } else {
      yield file;
    }
  }
}

function main() {
  const tests = [...repositoryFiles(root)].filter(path => path.endsWith('.test.mjs')).sort();
  let passed = 0;
  let failed = 0;
  for (const args of [...tests.map(path => ['--test', path]), [join(root, 'scripts/lint-agent-docs.mjs')]]) {
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    if (result.status === 0) passed++;
    else {
      failed++;
      console.error('Failed:', args.at(-1), result.error?.message ?? result.signal ?? result.status);
    }
  }
  console.log('Test files and document lint: ' + passed + ' passed, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
