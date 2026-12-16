import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '../scripts/lib/adapters/shared.mjs';
import { temporary } from './fixture.mjs';
import { acquireSlot, releaseSlot } from '../scripts/lib/slots.mjs';

const runner = fileURLToPath(new URL('../scripts/run-codex.ps1', import.meta.url));
const rubric = new URL('../references/review-rubric.md', import.meta.url);
const pill = '[Codex Loop](sidecar://codex-loop-viewer/viewer/)';

function mockWrapper(t, cliSource) {
  const root = temporary(t);
  const bin = join(root, 'bin');
  const stub = join(bin, 'node_modules/@openai/codex/bin/codex.js');
  mkdirSync(dirname(stub), { recursive: true });
  writeFileSync(join(bin, 'codex.cmd'), '@exit /b 1');
  writeFileSync(stub, cliSource);
  const pwsh = resolveExecutable('pwsh.exe', root);
  const slots = join(root, 'slots.json');
  const env = { ...process.env, PATH: [bin, dirname(process.execPath), join(process.env.SystemRoot, 'System32')].join(';'),
    USERPROFILE: root, CODEX_HOME: join(root, '.codex'), CODEX_LOOP_SLOTS_FILE: slots,
    ANTIGRAVITY_APP_DATA_DIR: join(root, 'agy') };
  const runDir = join(root, 'run');
  const invoke = (args, script = runner) => spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-File', script,
    '-WorkDir', root, '-RunDir', runDir, ...args], { env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  return { root, pwsh, slots, env, runDir, invoke };
}

test('wrapper and both engines publish recovery actions and respect the local viewer switch', async t => {
  const { root, pwsh, slots, env, runDir, invoke } = mockWrapper(t, `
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
    const result = invoke(['-Prompt', 'offline', ...args]);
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

// Exercise the two wire formats and let the real wrapper register the sidebar title.
const initialHandoff = { status: 'done', summary: 'checked', root_cause: null, changed_files: [],
  guards_and_fallbacks: [], review_responses: [], verification: [], assumptions: [], design_concerns: [],
  unverified_gaps: [], questions: [], permission_request: null };
const confirmed = { id: 'R1', stance: 'accept', rationale: 'verified the fix', evidence: '', codex_proposal: '', applied: false };

function captureCli() {
  const fs = require('node:fs');
  const send = value => console.log(JSON.stringify(value));
  const id = process.env.MOCK_SESSION;
  const handoff = process.env.MOCK_HANDOFF;
  if (process.argv.includes('--version')) return console.log('mock 1');
  if (process.argv.includes('exec')) {
    fs.writeFileSync(process.env.MOCK_PROMPT, fs.readFileSync(0));
    fs.writeFileSync(process.argv[process.argv.indexOf('-o') + 1], handoff);
    send({ type: 'thread.started', thread_id: id });
    return;
  }
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { method, params, id: rpcId } = JSON.parse(line);
    const reply = result => send({ id: rpcId, result });
    if (['thread/start', 'thread/resume', 'thread/read'].includes(method)) {
      reply({ thread: { id, section: 'mock' } });
    } else if (method === 'turn/start') {
      fs.writeFileSync(process.env.MOCK_PROMPT, params.input[0].text);
      const item = { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: handoff };
      reply({ turn: { id: 'turn-1' } });
      send({ method: 'item/completed', params: { turnId: 'turn-1', item } });
      send({ method: 'turn/completed', params: { turn: { id: 'turn-1', status: 'completed', items: [item] } } });
    } else if (rpcId) reply({});
  });
}

function mockHandoffRunner(t) {
  const fixture = mockWrapper(t, `(${captureCli})();`);
  fixture.env.MOCK_SESSION = '00000000-0000-4000-a000-000000000002';
  fixture.env.MOCK_PROMPT = join(fixture.root, 'received.txt');
  return fixture;
}

for (const engine of ['app-server', 'exec']) {
  test(engine + ' receives one report gate on dispatch and resume and preserves the brief metadata', t => {
    const { root, env, invoke } = mockHandoffRunner(t);
    const gate = /<!-- codex-loop:evidence-gate:start -->([\s\S]*?)<!-- codex-loop:evidence-gate:end -->/
      .exec(readFileSync(rubric, 'utf8'))[1].trim();
    const id = env.MOCK_SESSION;
    const sessions = join(env.CODEX_HOME, 'sessions');
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, 'rollout-test-' + id + '.jsonl'), '{}\n');

    const title = '核对设备预览';
    const brief = join(root, '原始任务书.md');
    const embedded = '\n\n' + gate + '\n保留本轮验收条件。';
    const initial = '# ' + title + '\r\n核对调用方。' + (engine === 'exec' ? embedded : '');
    const resume = '# 复核\n检查修订。' + (engine === 'app-server' ? embedded : '');
    writeFileSync(brief, initial);
    for (const [args, raw, source, handoff] of [
      [['-Engine', engine, '-TaskKind', 'review', '-PromptFile', brief], initial, brief, initialHandoff],
      [['-SessionId', id, '-Prompt', resume], resume, null, { ...initialHandoff, review_responses: [confirmed] }],
    ]) {
      env.MOCK_HANDOFF = JSON.stringify(handoff);
      const result = invoke(args);
      assert.equal(result.status, 0, String(result.error || result.stderr || result.stdout));
      const status = JSON.parse(result.stdout);
      assert.equal(status.state, 'finished');
      assert.deepEqual(status.handoff, handoff);
      assert.equal(status.engine, engine);
      assert.equal(status.sidebar_title, title);
      assert.equal(status.source_prompt_file, source);
      const received = readFileSync(env.MOCK_PROMPT, 'utf8');
      assert.equal(received, readFileSync(status.prompt_file, 'utf8'));
      assert.equal(received.split(gate).length, 2);
      assert.equal(received, raw.includes(gate) ? raw : raw + '\n\n' + gate);
      assert.equal(readFileSync(brief, 'utf8'), initial);
    }
  });

  test(engine + ' rejects write claims in readonly implement and preserves the raw handoff', t => {
    const { env, invoke } = mockHandoffRunner(t);
    env.MOCK_HANDOFF = JSON.stringify({ ...initialHandoff,
      changed_files: [{ path: 'f', change: 'edited' }],
      guards_and_fallbacks: [{ location: 'f:1', guard: 'new check', evidence: 'caller:3' }],
      review_responses: [{ ...confirmed, applied: true }],
    }, null, 2);
    const result = invoke(['-Engine', engine, '-TaskKind', 'implement', '-Mode', 'readonly', '-Prompt', '检查现有修复']);
    assert.equal(result.status, 1, String(result.error || result.stderr || result.stdout));
    const status = JSON.parse(result.stdout);
    assert.equal(status.state, 'failed');
    assert.equal(status.error_kind, 'invalid_handoff');
    assert.equal(status.handoff, null);
    for (const field of ['changed_files', 'guards_and_fallbacks', 'applied']) {
      assert.ok(status.errors.some(error => error.includes(field)), status.errors.join('\n'));
    }
    assert.deepEqual(JSON.parse(readFileSync(status.status_file, 'utf8')), status);
    assert.equal(readFileSync(status.handoff_file, 'utf8'), env.MOCK_HANDOFF);
  });
}

test('an unreadable or malformed rubric fails preflight before launching Codex', t => {
  const { root, env, invoke } = mockWrapper(t, "require('node:fs').writeFileSync(process.env.MOCK_LAUNCH, 'launched');");
  env.MOCK_LAUNCH = join(root, 'codex-called');
  const installed = join(root, 'installed');
  // Copy the runner and its inputs only. The test temp directory can be inside this skill.
  for (const dir of ['scripts', 'references']) {
    cpSync(new URL(`../${dir}/`, import.meta.url), join(installed, dir), { recursive: true });
  }
  const file = join(installed, 'references/review-rubric.md');
  const start = '<!-- codex-loop:evidence-gate:start -->';
  const end = '<!-- codex-loop:evidence-gate:end -->';
  unlinkSync(file);
  for (const [content, reason] of [
    [null, /read|find|found/i],
    [start, /found \[start\]/],
    [start + end + end, /found \[start, end, end\]/],
    [end + start, /found \[end, start\]/],
    [start + '\r\n \t' + end, /empty/i],
  ]) {
    if (content !== null) writeFileSync(file, content);
    const result = invoke(['-Prompt', '检查预览'], join(installed, 'scripts/run-codex.ps1'));
    assert.equal(result.status, 1, String(result.error || result.stderr));
    const status = JSON.parse(result.stdout);
    assert.equal(status.error_kind, 'runner_error');
    assert.ok(status.errors[0].includes(file), status.errors[0]);
    assert.match(status.errors[0], reason);
    assert.equal(JSON.parse(readFileSync(status.status_file)).state, 'failed');
    assert.equal(existsSync(env.MOCK_LAUNCH), false);
  }
});
