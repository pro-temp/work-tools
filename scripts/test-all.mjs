import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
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

// All other discovered files, including new tests, run in quick mode.
const integration = new Set([
  'skills/codex-loop/tests/app-server-idle.test.mjs',
  'skills/codex-loop/tests/entrypoints.test.mjs',
  'skills/codex-loop/tests/gate.test.mjs',
  'skills/codex-loop/tests/run-status.test.mjs',
  'skills/codex-loop/tests/third-party-runner.test.mjs',
  'skills/confluence-flow/tests/confluence-flow.test.mjs',
  'skills/jira-flow/tests/jira-flow.test.mjs',
  'skills/usage-query/tests/query-usage.test.mjs',
  'tests/install.test.mjs',
  'tests/lint-agent-docs.test.mjs',
]);

const elapsed = start => ((performance.now() - start) / 1000).toFixed(2) + 's';

function main() {
  const start = performance.now();
  const tests = [...repositoryFiles(root)].filter(path => path.endsWith('.test.mjs'))
    .map(path => relative(root, path).split(sep).join('/')).sort();
  const quick = process.argv.slice(2).includes('--quick');
  const selected = quick ? tests.filter(path => !integration.has(path)) : tests;
  if (quick) console.log('Quick mode omitted integration tests:\n' + tests.filter(path => integration.has(path)).join('\n'));
  let passed = 0;
  let failed = 0;
  for (const args of [...selected.map(path => ['--test', '--experimental-test-isolation=none', '--test-concurrency=1', path]), ['scripts/lint-agent-docs.mjs']]) {
    const fileStart = performance.now();
    const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
    console.log(elapsed(fileStart), args.at(-1));
    if (result.status === 0) passed++;
    else {
      failed++;
      console.error('Failed:', args.at(-1), result.error?.message ?? result.signal ?? result.status);
    }
  }
  console.log('Test files and document lint: ' + passed + ' passed, ' + failed + ' failed in ' + elapsed(start));
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
