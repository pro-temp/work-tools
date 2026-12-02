import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { configAction } from '../scripts/lib/config.mjs';
import { readGate } from '../scripts/lib/gate.mjs';
import { normalizeReceipt } from '../scripts/lib/review-receipt.mjs';
import { parseDsh, runThirdParty } from '../scripts/lib/third-party-runner.mjs';
import { cli, pass, ready } from './fixture.mjs';

test('receipt JSON, fenced JSON, Markdown findings and contradictory / malformed results', () => {
  assert.equal(normalizeReceipt(JSON.stringify(pass)).verdict, 'pass');
  assert.equal(normalizeReceipt('审查结果\n```json\n' + JSON.stringify(pass) + '\n```').verdict, 'pass');
  assert.equal(normalizeReceipt(JSON.stringify({ verdict: 'PASS', summary: 'No [BLOCKING] findings', findings: [] })).verdict, 'pass');
  assert.equal(normalizeReceipt('未发现 [BLOCKING] 问题\n```json\n' + JSON.stringify(pass) + '\n```').verdict, 'pass');
  const md = normalizeReceipt('VERDICT: CHANGES_REQUESTED\n- [BLOCKING] missing check\n  caller:19\n- [ADVISORY] rename');
  assert.equal(md.verdict, 'changes_requested');
  assert.equal(md.findings.length, 2);
  assert.match(md.findings[0].evidence, /caller:19/);
  assert.equal(normalizeReceipt('VERDICT: PASS\n[ADVISORY] style').verdict, 'pass');
  for (const raw of ['fine', '{broken', 'VERDICT: PASS\nVERDICT: INCONCLUSIVE', 'VERDICT: PASS\n[BLOCKING] defect',
    'VERDICT: CHANGES_REQUESTED\n- [ADVISORY] style', { verdict: 'PASS', findings: [{ severity: 'BLOCKING', issue: 'bug' }] },
    { verdict: 'PASS', findings: [{ nonsense: true }] }]) assert.equal(normalizeReceipt(raw).verdict, 'inconclusive');
});

test('DSH rejects incomplete, invalid or mixed-session output', () => {
  const first = JSON.stringify({ type: 'session', sessionId: 'abc' });
  const final = { type: 'final', sessionId: 'abc', reason: { kind: 'completed' }, text: 'VERDICT: PASS' };
  for (const raw of [first, 'banner\n' + first, first + '\n' + JSON.stringify({ ...final, sessionId: 'def' }),
    first + '\n' + JSON.stringify({ ...final, reason: { kind: 'cancelled' } }), first + '\nnull']) {
    assert.equal(parseDsh(raw).verdict, 'inconclusive');
  }
  assert.equal(parseDsh(first + '\n' + JSON.stringify(final)).verdict, 'pass');
});

test('DSH executable with spaces receives flags and full stdin, records final event and rejects nonzero exit', async (t) => {
  const f = await ready(t);
  const dir = join(f.root, 'Program Files', 'dsh runtime');
  mkdirSync(dir, { recursive: true });
  const script = join(dir, 'mock.mjs');
  writeFileSync(script, `
    import { readFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    const prompt = readFileSync(0, 'utf8');
    assert.ok(prompt.includes(process.env.EXPECT_ID) && prompt.includes('+now changed') && prompt.includes('只读'));
    assert.deepEqual(process.argv.slice(2), ['--profile','headless','--patch',process.env.PATCH,'--json','--permission-mode','readonly','--approval-policy','never','-']);
    console.log(JSON.stringify({type:'session',sessionId:'stable'}));
    console.log(JSON.stringify({type:'thinking',text:'checking caller contracts'}));
    console.log(JSON.stringify({type:'status',phase:'step_end',turn:1,step:1,usage:{inputTokens:120,outputTokens:45,cacheReadTokens:30}}));
    console.log(JSON.stringify({type:'final',sessionId:'stable',reason:{kind:'completed'},text:'VERDICT: PASS\\nClean diff.'}));
    process.exitCode = Number(process.env.EXIT);
  `);
  const windows = process.platform === 'win32';
  const command = join(dir, windows ? 'mock dsh.cmd' : 'mock dsh');
  writeFileSync(command, windows ? '@echo off\r\n"' + process.execPath + '" "%~dp0mock.mjs" %*\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n');
  chmodSync(command, 0o755);
  const patch = join(dir, 'read only.yml');
  writeFileSync(patch, '- id: agent-default-model\n  config:\n    provider: magpie\n    model: workbuddy/deepseek-v4.1-flash\n    reasoningEffort: max\n');
  const settings = { ...cli, adapter: 'dsh-headless', command, patch_file: patch, permission_mode: 'readonly', approval_policy: 'never',
    extra_env: { EXPECT_ID: f.snapshotId, PATCH: patch, EXIT: '0' } };
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const first = await runThirdParty(f);
  assert.equal(first.verdict, 'pass', readFileSync(join(f.runDir, 'third-party-review-1.log'), 'utf8'));
  assert.equal(first.model, 'workbuddy/deepseek-v4.1-flash');
  assert.equal(first.effort, 'max');
  assert.equal(first.raw_output, 'VERDICT: PASS\nClean diff.');
  assert.equal(first.thinking, 'checking caller contracts');
  assert.deepEqual(first.usage, { input_tokens: 120, output_tokens: 45, cached_input_tokens: 30, reasoning_output_tokens: 0 });
  assert.equal(readGate(f.runDir).final_status, 'passed');
  settings.extra_env.EXIT = '7';
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  assert.equal((await runThirdParty(f)).error_kind, 'process_error');
  assert.equal((await f.action('finalize')).ok, false);
});

for (const mode of ['stdin', 'arg_inline', 'arg_file']) {
  test('generic CLI ' + mode + ' preserves prompt, paths, literal placeholders and argv boundaries', async (t) => {
    const f = await ready(t);
    const mock = join(f.root, 'review cli.mjs');
    writeFileSync(mock, `
      import assert from 'node:assert/strict';
      import { readFileSync } from 'node:fs';
      const [mode, work, diff, ...rest] = process.argv.slice(2);
      const text = mode === 'arg_inline' ? rest[0] : readFileSync(mode === 'stdin' ? 0 : rest[0], 'utf8');
      assert.equal(process.cwd(), work);
      assert.ok(text.includes(readFileSync(diff, 'utf8')) && text.includes('literal {workdir} & "unicode 空格"'));
      assert.equal(rest.length, mode === 'stdin' ? 0 : 1);
      console.log('VERDICT: PASS\\n[ADVISORY] checked');
    `);
    const args_template = [mock, mode, '{workdir}', '{diff_file}'];
    if (mode !== 'stdin') args_template.push(mode === 'arg_inline' ? '{prompt}' : '{prompt_file}');
    await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli, args_template, prompt_delivery: mode } });
    const result = await runThirdParty({ ...f, task: 'literal {workdir} & "unicode 空格"' });
    assert.equal(result.verdict, 'pass', readFileSync(join(f.runDir, 'third-party-review-1.log'), 'utf8'));
    assert.equal(result.findings[0].severity, 'advisory');
  });
}

test('timeout terminates the reviewer and its child process', async (t) => {
  const f = await ready(t);
  const script = join(f.root, 'sleep.mjs');
  const pidFile = join(f.root, 'child.pid');
  writeFileSync(script, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},10000)'], {stdio:'ignore'});
    writeFileSync(process.argv[2], String(child.pid));
    setInterval(()=>{},10000);
  `);
  await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli, timeout_sec: 2, args_template: [script, pidFile] } });
  assert.equal((await runThirdParty(f)).error_kind, 'timeout');
  const pid = Number(readFileSync(pidFile));
  // Linux can retain a killed grandchild as a zombie until PID 1 reaps it.
  const stat = '/proc/' + pid + '/stat';
  if (process.platform === 'linux' && existsSync(stat)) assert.match(readFileSync(stat, 'utf8'), /\) Z /);
  else assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.equal((await f.action('finalize')).ok, false);
});

test('changing an already untracked file during review overrides even a valid PASS', async (t) => {
  const f = await ready(t);
  f.write('new.txt', 'before');
  const s = await f.action('snapshot');
  const mock = join(f.root, 'write.mjs');
  writeFileSync(mock, "import {writeFileSync} from 'node:fs';writeFileSync('new.txt','after');console.log('VERDICT: PASS');");
  await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli, args_template: [mock] } });
  const result = await runThirdParty({ ...f, snapshotId: s.snapshot_id });
  assert.equal(result.error_kind, 'workspace_tampered');
  assert.equal(result.verdict, 'inconclusive');
  assert.equal((await f.action('finalize')).ok, false);
});

test('MCP handoff pins snapshot and fingerprint; no parallel handoff or stale receipt', async (t) => {
  const f = await ready(t, { enabled: true, display_name: 'MCP', adapter: 'mcp', server_name: 'audit', tool_name: 'readonly' });
  const diff = join(f.runDir, 'final-diff.patch');
  const original = readFileSync(diff);
  writeFileSync(diff, 'replaced');
  await assert.rejects(runThirdParty(f), /Stale workspace or final-diff/);
  writeFileSync(diff, original);
  const handoff = await runThirdParty(f);
  assert.equal(handoff.adapter_handled_by_coordinator, true);
  assert.equal(handoff.tool_name, 'readonly');
  assert.match(handoff.prompt, /最终净 diff/);
  await assert.rejects(runThirdParty(f), /outstanding MCP/);
  await assert.rejects(f.action('record-review', { snapshotId: 'old', review: pass }), /snapshot/);
  assert.equal((await f.action('record-review', { snapshotId: f.snapshotId, review: pass })).verdict, 'pass');
  await runThirdParty(f);
  f.write('tracked', 'touched by MCP\n');
  assert.equal((await f.action('record-review', { snapshotId: f.snapshotId, review: pass })).error_kind, 'workspace_tampered');
  await assert.rejects(runThirdParty(f), /Two review rounds/);
});
