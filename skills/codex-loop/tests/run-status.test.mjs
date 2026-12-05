import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '../scripts/lib/adapters/shared.mjs';
import { temporary } from './fixture.mjs';
import { acquireSlot, releaseSlot } from '../scripts/lib/slots.mjs';

const runner = fileURLToPath(new URL('../scripts/run-codex.ps1', import.meta.url));
const pill = '[Codex Loop](sidecar://codex-loop-viewer/viewer/)';

test('wrapper and both engines publish recovery actions and respect the local viewer switch', async t => {
  const root = temporary(t);
  const bin = join(root, 'bin');
  const stub = join(bin, 'node_modules/@openai/codex/bin/codex.js');
  mkdirSync(dirname(stub), { recursive: true });
  writeFileSync(join(bin, 'codex.cmd'), '@exit /b 1');
  writeFileSync(stub, `
    if (process.argv.includes('--version')) console.log('mock 1');
    else if (process.argv.includes('app-server')) {
      const lines = require('node:readline').createInterface({ input: process.stdin });
      lines.on('line', line => {
        const {id, method} = JSON.parse(line);
        if (!id) return;
        if (method === 'initialize') {
          console.log(JSON.stringify({jsonrpc:'2.0', id, result:{}}));
          return;
        }
        console.log(JSON.stringify({jsonrpc:'2.0', id, error:{code:-1, message:process.env.MOCK_RPC_ERROR || 'at capacity'}}));
      });
    } else {
      require('node:fs').writeFileSync(process.argv[process.argv.indexOf('-o') + 1], '{}');
    }
  `);
  const pwsh = resolveExecutable('pwsh.exe', root);
  const slots = join(root, 'slots.json');
  const env = { ...process.env, PATH: [bin, dirname(process.execPath), join(process.env.SystemRoot, 'System32')].join(';'),
    USERPROFILE: root, CODEX_HOME: join(root, '.codex'), CODEX_LOOP_SLOTS_FILE: slots,
    ANTIGRAVITY_APP_DATA_DIR: join(root, 'agy') };
  const runDir = join(root, 'run');
  const check = (r, kind, expectedPill = false) => {
    assert.equal(r.status, 1, String(r.error || r.stderr));
    const result = JSON.parse(r.stdout);
    assert.equal(result.error_kind, kind, JSON.stringify(result));
    assert.ok(result.suggested_action?.trim(), kind);
    const saved = JSON.parse(readFileSync(result.status_file, 'utf8'));
    assert.equal(saved.suggested_action, result.suggested_action);
    assert.equal(saved.viewer_pill, expectedPill ? pill : undefined);
    assert.equal(result.viewer_pill, saved.viewer_pill);
    assert.deepEqual(r.stderr.split(/\r?\n/).filter(s => s.startsWith('CODEX_VIEWER_PILL=')),
      expectedPill ? ['CODEX_VIEWER_PILL=' + pill] : []);
    return result.suggested_action;
  };
  const config = join(root, '.gemini/config/config.json');
  mkdirSync(dirname(config), { recursive: true });
  const batch = cases => {
    const command = `
      $ErrorActionPreference = 'Stop'
      $plan = [Console]::In.ReadToEnd() | ConvertFrom-Json -AsHashtable
      foreach ($case in $plan.cases) {
        if ($case.Contains('viewer')) { [IO.File]::WriteAllText($plan.config, $case.viewer) }
        if ($case.Contains('loop')) { [IO.File]::WriteAllText($env:CODEX_LOOP_CONFIG, $case.loop) }
        [Console]::Error.WriteLine('--- run-codex case ---')
        $parameters = $case.parameters
        $stdout = & $plan.runner -WorkDir $plan.root -Prompt offline @parameters
        @{ status = $LASTEXITCODE; stdout = $stdout } | ConvertTo-Json -Compress
      }
    `;
    const plan = { root, runner, config, cases: cases.map(c => ({ ...c, parameters: { RunDir: runDir, ...c.parameters } })) };
    const r = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', command], {
      env, input: JSON.stringify(plan), encoding: 'utf8', windowsHide: true, timeout: 60000,
    });
    assert.equal(r.status, 0, String(r.error || r.stderr));
    const results = r.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
    const stderr = r.stderr.split(/--- run-codex case ---\r?\n/).slice(1);
    assert.equal(results.length, cases.length);
    assert.equal(stderr.length, cases.length);
    return cases.map(({ kind, expectedPill }, i) => check({ ...results[i], stderr: stderr[i] }, kind, expectedPill));
  };
  const invalid = { TaskKind: 'review', Mode: 'workspace' };
  const plugin = enabled => JSON.stringify({ plugins: { 'codex-loop-viewer': { enabled } } });
  const id = '00000000-0000-4000-a000-000000000001';
  const sessions = join(env.CODEX_HOME, 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, 'rollout-test-' + id + '.jsonl'), '{}\n');
  mkdirSync(dirname(env.CODEX_LOOP_CONFIG), { recursive: true });
  batch([
    { kind: 'invalid_arguments', parameters: { ...invalid, ReportStartup: true } },
    ...['{', '{}', plugin(false), plugin('true')].map(viewer => ({
      kind: 'invalid_arguments', viewer, parameters: { ...invalid, ReportStartup: true },
    })),
    { kind: 'invalid_arguments', viewer: plugin(true), parameters: invalid },
    { kind: 'invalid_session', expectedPill: true, parameters: { ReportStartup: true, SessionId: 'invalid' } },
    { kind: 'unknown_resume_mode', parameters: { SessionId: id } },
    { kind: 'invalid_max_concurrency', parameters: { MaxConcurrency: 0 } },
    { kind: 'invalid_config', loop: '{' },
  ]);
  writeFileSync(env.CODEX_LOOP_CONFIG, '{"version":1,"max_concurrency":1}');
  assert.equal((await acquireSlot({ attempt_id: 'owner', session_id: id, run_dir: runDir, runner_pid: process.pid }, slots)).ok, true);
  try {
    const other = join(root, 'other');
    const [, , action] = batch([
      { kind: 'duplicate_run_dir' },
      { kind: 'slots_full', parameters: { RunDir: other } },
      { kind: 'active_writer', parameters: { RunDir: other, Mode: 'readonly', SessionId: id } },
    ]);
    assert.match(action, /active local codex-loop worker/i);
    assert.match(action, /wait for it to exit/i);
  } finally { await releaseSlot('owner', slots); }
  const run = (kind, args, expectedPill = false) => {
    const result = spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', runner, '-WorkDir', root,
      '-RunDir', runDir, '-Prompt', 'offline', ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    return check(result, kind, expectedPill);
  };
  run('capacity', ['-ReportStartup'], true);
  env.MOCK_RPC_ERROR = 'Thread already has an active writer';
  const action = run('active_writer', ['-Mode', 'readonly', '-SessionId', id]);
  assert.match(action, /return the existing thread link and stop automated rework/i);
  assert.match(action, /immediately start a new session.*same baseline/i);
  assert.doesNotMatch(action, /wait|exit/i);
  run('invalid_handoff', ['-ReportStartup', '-Engine', 'exec'], true);
});
