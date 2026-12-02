import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { configAction } from '../scripts/lib/config.mjs';
import { readGate } from '../scripts/lib/gate.mjs';
import { normalizeReceipt } from '../scripts/lib/review-receipt.mjs';
import { parseDsh, runThirdParty } from '../scripts/lib/third-party-runner.mjs';
import { cli, pass, profilePatch, ready } from './fixture.mjs';

function mockDsh(dir, source) {
  mkdirSync(dir, { recursive: true });
  const script = join(dir, 'mock.mjs');
  writeFileSync(script, source);
  const windows = process.platform === 'win32';
  const command = join(dir, windows ? 'mock dsh.cmd' : 'mock dsh');
  writeFileSync(command, windows ? '@echo off\r\n"' + process.execPath + '" "%~dp0mock.mjs" %*\r\n' : '#!/bin/sh\nexec "' + process.execPath + '" "' + script + '" "$@"\n');
  chmodSync(command, 0o755);
  return command;
}

async function configureSync(f, options = {}) {
  const trace = join(f.root, 'invocation.json');
  const command = mockDsh(join(f.root, 'mock DSH'), `
    import { readFileSync, writeFileSync } from 'node:fs';
    const args = process.argv.slice(2);
    const patches = args.filter((_, i) => args[i - 1] === '--patch');
    const pending = JSON.parse(readFileSync(process.env.LEDGER)).third_party_reviews.at(-1);
    writeFileSync(process.env.TRACE, JSON.stringify({ args, patches: patches.map(path => readFileSync(path, 'utf8')),
      home: process.env.DSH_HOME, pending: [pending.model, pending.effort] }));
    console.log(JSON.stringify({ type: 'session', sessionId: 'test' }));
    console.log(JSON.stringify({ type: 'final', sessionId: 'test', reason: { kind: 'completed' }, text: 'VERDICT: PASS' }));
    process.exitCode = Number(process.env.MOCK_EXIT);
  `);
  const settings = { ...cli, adapter: 'dsh-headless', sync_profile: 'desktop', permission_mode: 'readonly',
    approval_policy: 'never', command, ...options,
    extra_env: { MOCK_EXIT: '0', TRACE: trace, LEDGER: join(f.runDir, 'gate-state.json'), ...options.extra_env } };
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  return { settings, invocation: () => JSON.parse(readFileSync(trace)) };
}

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
  const command = mockDsh(dir, `
    import { readFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    const prompt = readFileSync(0, 'utf8');
    assert.ok(prompt.includes(process.env.EXPECT_ID) && prompt.includes('+now changed') && prompt.includes('源码静态审查') && prompt.includes('严禁运行任何测试脚本'));
    assert.deepEqual(process.argv.slice(2), ['--profile','headless','--patch',process.env.PATCH,'--json','--permission-mode','readonly','--approval-policy','never','-']);
    console.log(JSON.stringify({type:'session',sessionId:'stable'}));
    console.log(JSON.stringify({type:'thinking',text:'checking caller contracts'}));
    console.log(JSON.stringify({type:'status',phase:'step_end',turn:1,step:1,usage:{inputTokens:120,outputTokens:45,cacheReadTokens:30}}));
    console.log(JSON.stringify({type:'final',sessionId:'stable',reason:{kind:'completed'},text:'VERDICT: PASS\\nClean diff.'}));
    process.exitCode = Number(process.env.EXIT);
  `);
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

test('sync_profile forwards only the raw LLM rows before the readonly patch and refreshes every round', async (t) => {
  const f = await ready(t);
  const home = join(f.root, 'extra DSH home');
  const profile = profilePatch(home);
  const pi = ["- id: 'llm-pi-ai' # custom routes", "  name: '@deepseek-ai/dsh-llm-pi-ai'", '  config:',
    '    providers:', '      magpie:', '        models:', '          - id: workbuddy/deepseek-v4.1-flash',
    "            alias: !!js 'ctx.route'", '        apiKey: fixture-secret', ''].join('\r\n');
  const firstModel = ['- id: agent-default-model # magpie', '  config: # selection', "    provider: 'magpie'",
    '    model: "workbuddy/deepseek-v4.1-flash" # selected', "    reasoningEffort: 'max'", ''].join('\r\n');
  const native = '- id: llm-deepseek\n  disabled: false\n';
  const account = "- id: llm-deepseek-account\n  name: '@deepseek-ai/dsh-llm-deepseek-account'\n  disabled: false";
  const ui = '- id: ui-settings\n  config:\n    choices:\n      - id: agent-default-model\n        config:\n          model: nested\n';
  const local = '-\n  id: local-workspace\n  config:\n    allowWrite: true\n';
  writeFileSync(profile, '\uFEFF' + ui + pi + local + firstModel + '- insert:\n    - id: llm-deepseek\n');
  writeFileSync(join(home, 'cordis.patch.yml'), native + ui + account);
  const policy = join(f.root, 'readonly policy.yml');
  const policyText = '- id: fs-sandbox\n  config:\n    permissionMode: readonly\n';
  writeFileSync(policy, policyText);
  const { invocation } = await configureSync(f, { patch_file: policy, extra_env: { DSH_HOME: home } });
  const first = await runThirdParty(f);
  assert.equal(first.verdict, 'pass', first.summary);
  assert.deepEqual([first.model, first.effort], ['workbuddy/deepseek-v4.1-flash', 'max']);
  const call = invocation();
  const overlay = call.args[3];
  assert.equal(call.home, home);
  assert.deepEqual(call.args, ['--profile', 'headless', '--patch', overlay, '--patch', policy, '--json',
    '--permission-mode', 'readonly', '--approval-policy', 'never', '-']);
  assert.deepEqual(call.patches, [pi + firstModel + native + account + '\n', policyText]);
  assert.deepEqual(call.pending, [first.model, first.effort]);
  assert.equal(dirname(dirname(overlay)), realpathSync(tmpdir()));
  assert.match(basename(dirname(overlay)), /^codex-loop-dsh-/);
  assert.equal(existsSync(dirname(overlay)), false);
  const secondModel = "- id: 'agent-default-model' # changed in Desktop\n  config:\n    provider: magpie\n    model: second#route\n";
  writeFileSync(profile, pi + secondModel);
  const second = await runThirdParty(f);
  assert.equal(second.verdict, 'pass', second.summary);
  assert.deepEqual([second.model, second.effort], ['second#route', null]);
  assert.deepEqual(invocation().pending, ['second#route', null]);
  assert.equal(invocation().patches[0], pi + secondModel + native + account + '\n');
  assert.equal(existsSync(dirname(invocation().args[3])), false);
  assert.deepEqual(readGate(f.runDir).third_party_reviews, [first, second]);
  for (const name of readdirSync(f.runDir)) {
    assert.doesNotMatch(name, /overlay|cordis|\.yml$/);
    assert.doesNotMatch(readFileSync(join(f.runDir, name), 'utf8'), /fixture-secret/);
  }
});

test('home overrides the complete sync config; a disabled-only home row preserves the desktop selection', async (t) => {
  const f = await ready(t);
  const home = process.env.DSH_HOME;
  const desktop = '- id: agent-default-model\n  config:\n    provider: test\n    model: desktop\n    reasoningEffort: max\n';
  writeFileSync(profilePatch(home), desktop);
  const homeFile = join(home, 'cordis.patch.yml');
  const override = '- id: agent-default-model\n  config:\n    provider: test\n    model: home\n';
  writeFileSync(homeFile, override);
  const { settings, invocation } = await configureSync(f, { extra_env: { DSH_HOME: '   ' } });
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.model, first.effort], ['pass', 'home', null]);
  assert.deepEqual(invocation().patches, [desktop + override]);
  assert.equal(invocation().home, home);
  const disabledOnly = '- id: agent-default-model\n  disabled: false\n';
  writeFileSync(homeFile, disabledOnly);
  settings.extra_env.MOCK_EXIT = '7';
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const second = await runThirdParty(f);
  assert.deepEqual([second.error_kind, second.model, second.effort], ['process_error', 'desktop', 'max']);
  assert.deepEqual(invocation().patches, [desktop + disabledOnly]);
  assert.equal(existsSync(dirname(invocation().args[3])), false);
});

test('reviewer patch replaces config, then explicit reviewer and invocation metadata take precedence', async (t) => {
  const f = await ready(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: agent-default-model\n  config:\n    model: desktop\n    reasoningEffort: max\n');
  const policy = join(f.root, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config:\n    model: pinned\n');
  const { settings, invocation } = await configureSync(f, { patch_file: policy });
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.model, first.effort], ['pass', 'pinned', null]);
  Object.assign(settings, { model: 'from-config', effort: 'high' });
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const second = await runThirdParty({ ...f, effort: ' low ' });
  assert.deepEqual([second.verdict, second.model, second.effort], ['pass', 'from-config', 'low']);
  assert.deepEqual(invocation().pending, [second.model, second.effort]);
});

test('a system temp directory inside RunDir cannot receive a provider overlay', async (t) => {
  const f = await ready(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: llm-pi-ai\n  config:\n    apiKey: fixture-secret\n');
  const { settings } = await configureSync(f);
  const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const previous = process.env[key];
  process.env[key] = f.runDir;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  const review = await runThirdParty(f);
  assert.equal(review.error_kind, 'review_error');
  assert.match(review.summary, /temporary directory outside RunDir/);
  assert.equal(existsSync(settings.extra_env.TRACE), false);
  assert.ok(readdirSync(f.runDir).every((name) => !name.startsWith('codex-loop-dsh-')));
});

test('no synchronized rows needs no overlay; a missing profile consumes a failed round before launch', async (t) => {
  const f = await ready(t);
  const desktop = profilePatch(process.env.DSH_HOME);
  writeFileSync(desktop, '- id: ui-desktop\n  config: {}\n');
  writeFileSync(join(process.env.DSH_HOME, 'cordis.patch.yml'), '- id: local-workspace\n  disabled: true\n');
  const { settings, invocation } = await configureSync(f);
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.model, first.effort], ['pass', null, null]);
  assert.deepEqual(invocation().args, ['--profile', 'headless', '--json', '--permission-mode', 'readonly', '--approval-policy', 'never', '-']);
  unlinkSync(desktop);
  unlinkSync(settings.extra_env.TRACE);
  const second = await runThirdParty(f);
  assert.deepEqual([second.round, second.verdict, second.error_kind], [2, 'inconclusive', 'review_error']);
  assert.ok(second.summary.includes(desktop));
  assert.equal(existsSync(settings.extra_env.TRACE), false);
  assert.deepEqual(readGate(f.runDir).third_party_reviews[1], second);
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
