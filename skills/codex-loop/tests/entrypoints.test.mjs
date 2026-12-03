import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { assessment, cli, repo } from './fixture.mjs';

test('PowerShell public entry points complete one configured review with UTF-8 JSON and paths with spaces', async (t) => {
  const f = repo(t);
  const ps = (file, ...args) => JSON.parse(execFileSync('pwsh', ['-NoLogo', '-NoProfile', '-NonInteractive', '-File',
    fileURLToPath(new URL('../scripts/' + file + '.ps1', import.meta.url)), ...args], { encoding: 'utf8', windowsHide: true }));
  const mock = join(f.root, 'mock cli.mjs');
  writeFileSync(mock, "import assert from 'node:assert/strict';import {readFileSync} from 'node:fs'; assert.deepEqual(process.argv.slice(2), ['--model','local model','--effort=low']);console.log(readFileSync(0,'utf8').includes('实际验收')?'VERDICT: PASS':'VERDICT: INCONCLUSIVE');");
  ps('config-codex-loop', '-Action', 'set-concurrency', '-MaxConcurrency', '6');
  ps('config-codex-loop', '-Action', 'set-reviewer', '-Reviewer', 'local', '-ReviewerJson', JSON.stringify({ ...cli, args_template: [mock],
    model_args: ['--model', '{model}'], effort_args: ['--effort={effort}'] }));
  ps('config-codex-loop', '-Action', 'set-gate', '-Threshold', '5');
  assert.equal(ps('config-codex-loop', '-Action', 'show').max_concurrency, 6);
  const doc = ps('config-codex-loop', '-Action', 'doctor');
  assert.equal(doc.ok, true);
  assert.equal(doc.max_concurrency, 6);
  const gate = (...args) => ps('gate-codex-loop', '-RunDir', f.runDir, ...args);
  assert.equal(gate('-Action', 'check-config', '-BatchId', ' 联合验收 ').should_skip, false);
  f.write('new.js', 'let n = 0;\n');
  const s = gate('-Action', 'snapshot', '-WorkDir', f.workDir, '-MultiWorktree', '-BatchId', '联合验收');
  assert.equal(s.volume_metrics.multi_worktree, true);
  assert.equal(gate('-Action', 'record-score', '-SnapshotId', s.snapshot_id, '-AssessmentJson', JSON.stringify(assessment)).decision, 'trigger');
  const review = ps('run-third-party-review', '-WorkDir', f.workDir, '-RunDir', f.runDir, '-Task', '实际验收', '-Model', 'local model', '-Effort', 'low');
  assert.equal(review.verdict, 'pass', review.summary);
  assert.equal(gate('-Action', 'finalize', '-WorkDir', f.workDir).ok, true);
  assert.equal(JSON.parse(readFileSync(join(f.runDir, 'gate-state.json'))).batch_id, '联合验收');
});
