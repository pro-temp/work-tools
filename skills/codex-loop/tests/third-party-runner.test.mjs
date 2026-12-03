import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { configAction } from '../scripts/lib/config.mjs';
import { readGate } from '../scripts/lib/gate.mjs';
import { normalizeReceipt } from '../scripts/lib/review-receipt.mjs';
import dsh from '../scripts/lib/adapters/dsh-headless.mjs';
import { runThirdParty } from '../scripts/lib/third-party-runner.mjs';
import { assessment, change, cli, pass, profilePatch, ready } from './fixture.mjs';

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
      home: process.env.DSH_HOME, pending: [pending.model, pending.effort], prompt: readFileSync(0, 'utf8') }));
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

test('receipt JSON accepts one matching verdict line and preserves the structured receipt', () => {
  const summary = 'Literal } then {, an escaped quote \\", a backslash \\, and VERDICT: PASS';
  for (const [verdict, severity, tail] of [
    ['PASS', 'advisory', '\n\nVERDICT: PASS'],
    ['Changes_Requested', 'blocking', '\r\n \tvErDiCt:\tcHaNgEs_ReQuEsTeD \t\r\n'],
    ['INCONCLUSIVE', 'advisory', '\nVERDICT: inconclusive'],
  ]) {
    const findings = [{ severity, issue: 'unexpected }', evidence: summary, suggestion: 'inspect {' }];
    const json = JSON.stringify({ verdict, summary, findings }, null, 2);
    assert.deepEqual(normalizeReceipt(json + tail), { verdict: verdict.toLowerCase(), summary, findings, error_kind: null });
  }
});

test('receipt JSON rejects conflicting verdicts, extra content and damaged objects', () => {
  const json = JSON.stringify(pass);
  const changes = JSON.stringify({ verdict: 'CHANGES_REQUESTED', findings: [{ severity: 'blocking', issue: 'bug' }] });
  for (const raw of [json + '\nVERDICT: CHANGES_REQUESTED', changes + '\nVERDICT: PASS']) {
    const receipt = normalizeReceipt(raw);
    assert.deepEqual([receipt.verdict, receipt.error_kind], ['inconclusive', 'inconsistent_verdict']);
  }
  for (const raw of [
    json + '\nVERDICT: PASS\nextra', json + '\nextra\nVERDICT: PASS',
    json + '\n[BLOCKING] defect\nVERDICT: PASS', json + '\nVERDICT: PASS\n[ADVISORY] style',
    json + '\nVERDICT: PASS\nVERDICT: PASS', json + '\n' + json + '\nVERDICT: PASS',
    json + '\n```json\n' + json + '\n```',
    json + ' VERDICT: PASS', json + '\nVERDICT:\nPASS', json + '\nVERDICT: UNKNOWN',
    json.slice(0, -1) + '\nVERDICT: PASS', '{"verdict":"PASS",}\nVERDICT: PASS',
    '{"verdict":"PASS"}\nVERDICT: PASS', '{"verdict":"UNKNOWN","findings":[]}\nVERDICT: INCONCLUSIVE',
    '```json\n' + json + '\nVERDICT: PASS\n```',
  ]) {
    const receipt = normalizeReceipt(raw);
    assert.deepEqual([receipt.verdict, receipt.error_kind], ['inconclusive', 'invalid_receipt'], raw);
  }
});

test('DSH rejects incomplete, invalid or mixed-session output', () => {
  const first = JSON.stringify({ type: 'session', sessionId: 'abc' });
  const final = { type: 'final', sessionId: 'abc', reason: { kind: 'completed' }, text: 'VERDICT: PASS' };
  for (const raw of [first, 'banner\n' + first, first + '\n' + JSON.stringify({ ...final, sessionId: 'def' }),
    first + '\n' + JSON.stringify({ ...final, reason: { kind: 'cancelled' } }), first + '\nnull']) {
    assert.equal(dsh.parseOutput(raw, '').receipt.verdict, 'inconclusive');
  }
  assert.equal(dsh.parseOutput(first + '\n' + JSON.stringify(final), '').receipt.verdict, 'pass');
});

test('partial DSH stdout retains valid counters and measures only an observed session', async (t) => {
  const f = await ready(t);
  const command = mockDsh(f.root, `
    console.log('invalid NDJSON');
    console.log(JSON.stringify({ type: 'status', phase: 'step_end' }));
    console.log(JSON.stringify({ type: 'tool_call' }));
    if (process.env.SESSION === 'yes') process.stdout.write(JSON.stringify({ type: 'session', sessionId: 'later' }));
  `);
  const settings = { ...cli, adapter: 'dsh-headless', command, extra_env: { SESSION: 'no' } };
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const first = await runThirdParty(f);
  assert.equal(first.error_kind, 'invalid_ndjson');
  assert.deepEqual(first.metrics, { steps: 1, tool_calls: 1 });
  assert.equal(first.timings_ms.startup_ms, null);
  assert.equal(first.timings_ms.review_run_ms, null);
  assert.ok(Number.isInteger(first.timings_ms.process_ms));
  settings.extra_env.SESSION = 'yes';
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const second = await runThirdParty(f);
  assert.equal(second.error_kind, 'invalid_ndjson');
  assert.ok(Number.isInteger(second.timings_ms.startup_ms));
  assert.ok(Number.isInteger(second.timings_ms.review_run_ms));
});

test('DSH executable with spaces receives flags and full stdin, records final event and rejects nonzero exit', async (t) => {
  const f = await ready(t);
  const nested = join(f.workDir, 'review ledger');
  renameSync(f.runDir, nested);
  f.runDir = nested;
  const dir = join(f.root, 'Program Files', 'dsh runtime');
  const command = mockDsh(dir, `
    import { readFileSync, writeFileSync } from 'node:fs';
    import assert from 'node:assert/strict';
    const prompt = readFileSync(0, 'utf8');
    assert.ok(prompt.includes(process.env.EXPECT_ID) && prompt.includes('+now changed') && prompt.includes('源码静态审查') && prompt.includes('严禁运行任何测试脚本'));
    assert.deepEqual(process.argv.slice(2), ['--profile','headless','--patch',process.env.PATCH,'--json','--permission-mode','readonly','--approval-policy','never','-']);
    const readRound = () => JSON.parse(readFileSync(process.env.LEDGER)).third_party_reviews.at(-1);
    const initial = readRound();
    const session = JSON.stringify({type:'session',sessionId:'stable'});
    process.stdout.write(session.slice(0, 5));
    await new Promise(resolve => setTimeout(resolve, 40));
    console.log(session.slice(5));
    const deadline = Date.now() + 5000;
    let ready = readRound();
    while (!ready.review_started_at && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
      ready = readRound();
    }
    assert.ok(ready.review_started_at, 'session must reach the ledger before the final event');
    writeFileSync(process.env.TRACE, JSON.stringify({ initial, ready }));
    console.log(session);
    await new Promise(resolve => setTimeout(resolve, 40));
    console.log(JSON.stringify({type:'thinking',text:'checking caller contracts'}));
    console.log(JSON.stringify({type:'status',phase:'step_end',turn:1,step:1,usage:{inputTokens:120,outputTokens:45,cacheReadTokens:30}}));
    console.log(JSON.stringify({type:'tool_call'}));
    console.log(JSON.stringify({type:'tool_result'}));
    console.log(JSON.stringify({type:'tool_call'}));
    console.log(JSON.stringify({type:'status',phase:'step_start'}));
    console.log(JSON.stringify({type:'final',sessionId:'stable',reason:{kind:'completed'},text:'VERDICT: PASS\\nClean diff.'}));
    process.exitCode = Number(process.env.EXIT);
  `);
  const patch = join(dir, 'read only.yml');
  writeFileSync(patch, '- id: agent-default-model\n  config:\n    provider: magpie\n    model: workbuddy/deepseek-v4.1-flash\n    reasoningEffort: max\n');
  const settings = { ...cli, adapter: 'dsh-headless', command, patch_file: patch, permission_mode: 'readonly', approval_policy: 'never',
    extra_env: { EXPECT_ID: f.snapshotId, PATCH: patch, EXIT: '0', LEDGER: join(f.runDir, 'gate-state.json'), TRACE: join(f.root, 'progress.json') } };
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const first = await runThirdParty(f);
  assert.equal(first.verdict, 'pass', readFileSync(join(f.runDir, 'third-party-review-1.log'), 'utf8'));
  assert.equal(first.model, 'workbuddy/deepseek-v4.1-flash');
  assert.equal(first.effort, 'max');
  assert.equal(first.raw_output, 'VERDICT: PASS\nClean diff.');
  assert.equal(first.reviewer_session_id, 'stable');
  const { initial, ready: live } = JSON.parse(readFileSync(settings.extra_env.TRACE));
  assert.equal(initial.error_kind, 'awaiting_receipt');
  assert.equal(initial.started_at, new Date(initial.started_at).toISOString());
  assert.ok(Number.isInteger(initial.timings_ms.snapshot_verify_ms));
  assert.equal(initial.review_started_at, undefined);
  assert.equal(initial.timings_ms.startup_ms, null);
  assert.equal(live.error_kind, 'awaiting_receipt');
  assert.equal(live.started_at, initial.started_at);
  assert.equal(live.review_started_at, new Date(live.review_started_at).toISOString());
  assert.ok(Number.isInteger(live.timings_ms.pre_fingerprint_ms));
  assert.ok(Number.isInteger(live.timings_ms.startup_ms));
  assert.deepEqual([first.started_at, first.review_started_at, first.timings_ms.startup_ms],
    [initial.started_at, live.review_started_at, live.timings_ms.startup_ms]);
  assert.equal(first.finished_at, new Date(first.finished_at).toISOString());
  assert.ok(first.started_at <= first.review_started_at && first.review_started_at <= first.finished_at);
  assert.equal(first.thinking, 'checking caller contracts');
  assert.deepEqual(first.usage, { input_tokens: 120, output_tokens: 45, cached_input_tokens: 30, reasoning_output_tokens: 0 });
  assert.deepEqual(first.metrics, { steps: 1, tool_calls: 2 });
  assert.deepEqual(JSON.parse(readFileSync(join(f.runDir, 'third-party-review-1.json'))), first);
  assert.deepEqual(readGate(f.runDir).third_party_reviews[0], first);
  const timing = first.timings_ms;
  assert.deepEqual(Object.keys(timing).sort(), ['post_fingerprint_ms', 'pre_fingerprint_ms',
    'process_ms', 'review_run_ms', 'snapshot_verify_ms', 'startup_ms', 'total_ms']);
  assert.ok(Object.values(timing).every(ms => Number.isInteger(ms) && ms >= 0));
  assert.ok(timing.startup_ms >= 30 && timing.review_run_ms >= 30);
  assert.ok(Math.abs(timing.process_ms - timing.startup_ms - timing.review_run_ms) <= 1);
  assert.ok(timing.total_ms >= timing.process_ms);
  const log = readFileSync(join(f.runDir, 'third-party-review-1.log'), 'utf8');
  assert.deepEqual(JSON.parse(/^timings_ms=(.+)$/m.exec(log)[1]), timing);
  assert.match(log.split('--- stdout ---\n')[1], /^\{"type":"session"/);
  assert.equal(readGate(f.runDir).final_status, 'passed');
  settings.extra_env.EXIT = '7';
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  assert.equal((await runThirdParty(f)).error_kind, 'process_error');
  assert.equal((await f.action('finalize', { runDir: nested })).ok, false);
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
  assert.ok(call.prompt.includes(dsh.promptHint()));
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

test('explicit overrides follow the sync and review patches and replace only the effective selection', async (t) => {
  const f = await ready(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: agent-default-model\n  config:\n    provider: desktop\n    model: desktop\n    reasoningEffort: max\n');
  const policy = join(f.root, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config:\n    provider: review-route\n    model: pinned\n');
  const { settings, invocation } = await configureSync(f, { patch_file: policy });
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.model, first.effort], ['pass', 'pinned', null]);
  Object.assign(settings, { model: ' from-config ', effort: 'high' });
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const second = await runThirdParty({ ...f, effort: ' low ' });
  assert.deepEqual([second.verdict, second.model, second.effort], ['pass', 'from-config', 'low']);
  assert.deepEqual(invocation().pending, [second.model, second.effort]);
  const { args, patches } = invocation();
  const override = join(dirname(args[3]), 'override.patch.yml');
  assert.deepEqual(args.slice(2, 9), ['--patch', args[3], '--patch', policy, '--patch', override, '--json']);
  assert.equal(patches[2], '- id: agent-default-model\n  config:\n    provider: "review-route"\n    model: "from-config"\n    reasoningEffort: "low"\n');
  assert.equal(existsSync(dirname(override)), false);
});

test('effort alone retains Desktop provider and model, and blank flags keep the original overlay', async (t) => {
  const f = await ready(t);
  const desktop = '- id: agent-default-model\n  config: {provider: "via: #1", model: desktop, reasoningEffort: high}\n';
  writeFileSync(profilePatch(process.env.DSH_HOME), desktop);
  const { invocation } = await configureSync(f);
  const first = await runThirdParty({ ...f, effort: ' low ' });
  assert.equal(first.verdict, 'pass', first.summary);
  assert.deepEqual(invocation().patches, [desktop,
    '- id: agent-default-model\n  config:\n    provider: "via: #1"\n    model: "desktop"\n    reasoningEffort: "low"\n']);
  assert.equal(first.effort, 'low');
  assert.ok(!('metrics' in first));
  assert.equal(existsSync(dirname(invocation().args[5])), false);
  assert.equal((await runThirdParty({ ...f, model: ' ', effort: ' ' })).effort, 'high');
  assert.deepEqual(invocation().patches, [desktop]);
});

test('reviewer settings use the patch provider and a one-shot model remains a single quoted YAML scalar', async (t) => {
  const f = await ready(t);
  const policy = join(f.root, 'review.yml');
  const policyText = '- id: agent-default-model\n  config: {provider: review-route, model: base}\n';
  writeFileSync(policy, policyText);
  const { invocation } = await configureSync(f, { sync_profile: null, patch_file: policy, model: ' config-model ', effort: ' high ' });
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.model, first.effort], ['pass', 'config-model', 'high']);
  assert.deepEqual(invocation().patches, [policyText,
    '- id: agent-default-model\n  config:\n    provider: "review-route"\n    model: "config-model"\n    reasoningEffort: "high"\n']);
  const model = 'quote"\\line\n- id: llm-pi-ai #\u0085more';
  const second = await runThirdParty({ ...f, model });
  assert.deepEqual([second.verdict, second.model, second.effort], ['pass', model, 'high']);
  const [, patch] = invocation().patches;
  const lines = patch.trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.equal(JSON.parse(lines[3].slice('    model: '.length)), model);
  assert.equal(existsSync(dirname(invocation().args[5])), false);
});

test('an effort override without a model consumes a review_error without launching DSH', async (t) => {
  const f = await ready(t);
  const policy = join(f.root, 'review.yml');
  const policyText = '- id: agent-default-model\n  config: {provider: review-route}\n';
  writeFileSync(policy, policyText);
  const { settings, invocation } = await configureSync(f, { sync_profile: null, patch_file: policy });
  const review = await runThirdParty({ ...f, effort: 'low' });
  assert.equal(review.error_kind, 'review_error');
  assert.match(review.summary, /-Model.*reviewer\.model/);
  assert.equal(existsSync(settings.extra_env.TRACE), false);
  assert.equal(review.timings_ms.process_ms, null);
  assert.deepEqual(readGate(f.runDir).third_party_reviews, [review]);
  assert.deepEqual(readFileSync(join(f.runDir, 'third-party-review-1.patch')), readFileSync(join(f.runDir, 'final-diff.patch')));
  const retry = await runThirdParty({ ...f, model: 'single' });
  assert.equal(retry.verdict, 'pass');
  assert.deepEqual(invocation().patches, [policyText, '- id: agent-default-model\n  config:\n    provider: "review-route"\n    model: "single"\n']);
});

test('an explicit model needs a provider in the effective config, even when an earlier layer has one', async (t) => {
  const f = await ready(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: agent-default-model\n  config: {provider: desktop, model: base}\n');
  const policy = join(f.root, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config: {model: pinned}\n');
  const { settings } = await configureSync(f, { patch_file: policy });
  const review = await runThirdParty({ ...f, model: 'single' });
  assert.deepEqual([review.verdict, review.error_kind, review.timings_ms.process_ms], ['inconclusive', 'review_error', null]);
  assert.match(review.summary, /provider.*sync_profile.*patch_file/);
  assert.equal(existsSync(settings.extra_env.TRACE), false);
  assert.deepEqual(readGate(f.runDir).third_party_reviews, [review]);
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
  const policy = join(f.root, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config: {provider: review-route, model: base}\n');
  await configureSync(f, { sync_profile: null, patch_file: policy });
  const overrideOnly = await runThirdParty({ ...f, model: 'explicit' });
  assert.equal(overrideOnly.error_kind, 'review_error');
  assert.match(overrideOnly.summary, /temporary directory outside RunDir/);
  assert.equal(existsSync(settings.extra_env.TRACE), false);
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
      assert.doesNotMatch(text, /pwsh|Get-ChildItem|Select-String/);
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
    assert.equal(result.timings_ms.startup_ms, null);
    assert.equal(result.timings_ms.review_run_ms, null);
    assert.equal(result.review_started_at, undefined);
    assert.ok(Date.parse(result.finished_at) >= Date.parse(result.started_at));
    assert.ok(Number.isInteger(result.timings_ms.process_ms));
    assert.ok(!('metrics' in result));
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

test('a same-snapshot retry after process_error receives the full initial review prompt', async (t) => {
  const f = await ready(t);
  const { settings, invocation } = await configureSync(f, { sync_profile: null, extra_env: { MOCK_EXIT: '7' } });
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.error_kind, first.findings], ['inconclusive', 'process_error', []]);
  const initialPrompt = invocation().prompt;
  assert.match(initialPrompt, /输出格式二选一，不要混用/);
  assert.match(initialPrompt, /不要在 JSON 前后附加说明或 VERDICT: 行/);
  settings.extra_env.MOCK_EXIT = '0';
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const retry = await runThirdParty(f);
  assert.deepEqual([retry.round, retry.verdict, retry.snapshot_id], [2, 'pass', first.snapshot_id]);
  assert.equal(invocation().prompt, initialPrompt);
  assert.doesNotMatch(initialPrompt, /申诉复核|上轮发现|上轮阻断项/);
  assert.ok(initialPrompt.endsWith('最终净 diff\n' + readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8')));
});

test('MCP handoff pins snapshot and fingerprint; no parallel handoff or stale receipt', async (t) => {
  const f = await ready(t, { enabled: true, display_name: 'MCP', adapter: 'mcp', server_name: 'audit', tool_name: 'readonly' });
  const diff = join(f.runDir, 'final-diff.patch');
  const original = readFileSync(diff);
  writeFileSync(diff, 'replaced');
  await assert.rejects(runThirdParty(f), /Stale workspace or final-diff/);
  writeFileSync(diff, original);
  const handoff = await runThirdParty(f);
  const state = readGate(f.runDir);
  const startedAt = state.third_party_reviews[0].started_at;
  assert.equal(startedAt, new Date(startedAt).toISOString());
  assert.equal(state.pending_external.started_at, startedAt);
  assert.equal(handoff.adapter_handled_by_coordinator, true);
  assert.equal(handoff.tool_name, 'readonly');
  assert.match(handoff.prompt, /最终净 diff/);
  assert.ok(handoff.prompt.includes(f.workDir));
  assert.ok(handoff.prompt.includes(readFileSync(join(f.runDir, 'diff-stat.txt'), 'utf8').trimEnd()));
  assert.match(handoff.prompt, /同一步并行批量读取/);
  assert.doesNotMatch(handoff.prompt, /pwsh|Get-ChildItem|Select-String/);
  assert.ok(!handoff.prompt.includes(assessment.rationale) && !handoff.prompt.includes(assessment.watch_points[0]));
  await assert.rejects(runThirdParty(f), /outstanding MCP/);
  await assert.rejects(f.action('record-review', { snapshotId: 'old', review: pass }), /snapshot/);
  const prior = { ...change, findings: [{ severity: 'advisory', issue: 'naming' }, ...change.findings] };
  const review = await f.action('record-review', { snapshotId: f.snapshotId, review: prior });
  assert.equal(review.verdict, 'changes_requested');
  assert.equal(review.started_at, startedAt);
  assert.ok(Date.parse(review.finished_at) >= Date.parse(startedAt));
  assert.equal(review.review_started_at, undefined);
  assert.deepEqual(readGate(f.runDir).third_party_reviews[0], review);
  assert.deepEqual(JSON.parse(readFileSync(join(f.runDir, 'third-party-review-1.json'))), review);
  assert.equal(review.timings_ms.process_ms, null);
  assert.ok(Number.isInteger(review.timings_ms.post_fingerprint_ms));
  const appeal = 'caller:2 已有实测';
  const second = await runThirdParty({ ...f, appeal });
  assert.match(second.prompt, /本轮快照与上轮完全相同（未改代码，属申诉复核）/);
  assert.match(second.prompt, /优先逐项复核阻断项[\s\S]+blocking\n[^\n]*write regression[\s\S]+advisory\n[^\n]*naming/);
  assert.ok(second.prompt.includes(appeal));
  assert.ok(second.prompt.endsWith('最终净 diff\n' + original.toString('utf8')));
  f.write('tracked', 'touched by MCP\n');
  assert.equal((await f.action('record-review', { snapshotId: f.snapshotId, review: pass })).error_kind, 'workspace_tampered');
  await assert.rejects(runThirdParty(f), /Two review rounds/);
});

test('changed snapshot groups added, removed, modified and identical file patches ahead of the full diff', async (t) => {
  const f = await ready(t, { enabled: true, display_name: 'MCP', adapter: 'mcp', server_name: 'audit', tool_name: 'readonly' });
  f.git('config', 'core.quotePath', 'false');
  f.write('保持 原样.txt', 'unchanged patch\n');
  f.write('gone.txt', 'only in first review\n');
  const first = await f.action('snapshot');
  await runThirdParty({ ...f, snapshotId: first.snapshot_id });
  const firstPatch = readFileSync(join(f.runDir, 'final-diff.patch'));
  await f.action('record-review', { snapshotId: first.snapshot_id, review: change });
  unlinkSync(join(f.workDir, 'gone.txt'));
  f.write('tracked', 'fixed\n');
  f.write('new file.txt', 'added\n');
  const second = await f.action('snapshot');
  unlinkSync(join(f.runDir, 'diff-stat.txt'));
  const handoff = await runThirdParty({ ...f, snapshotId: second.snapshot_id });
  const currentPatch = readFileSync(join(f.runDir, 'final-diff.patch'));
  const [context, diff] = handoff.prompt.split('最终净 diff\n');
  assert.match(context, /改动概览\nnew file\.txt\ntracked\n保持 原样\.txt/);
  assert.match(context, /上轮→本轮补丁有变化的文件\n\n新增\nnew file\.txt\n\n移出\ngone\.txt\n\n补丁内容变化\ntracked\n\n与上轮补丁完全一致的文件\n保持 原样\.txt\n/);
  assert.equal(diff, currentPatch.toString('utf8'));
  assert.deepEqual(readFileSync(join(f.runDir, 'third-party-review-1.patch')), firstPatch);
  assert.deepEqual(readFileSync(join(f.runDir, 'third-party-review-2.patch')), currentPatch);
});

test('a previous round without an archived patch still supplies its findings and the current full diff', async (t) => {
  const f = await ready(t, { enabled: true, display_name: 'MCP', adapter: 'mcp', server_name: 'audit', tool_name: 'readonly' });
  await f.action('record-review', { snapshotId: f.snapshotId, review: change });
  f.write('tracked', 'fixed\n');
  const second = await f.action('snapshot');
  const { prompt } = await runThirdParty({ ...f, snapshotId: second.snapshot_id });
  assert.ok(prompt.includes(change.findings[0].issue));
  assert.doesNotMatch(prompt, /与上轮补丁完全一致的文件|本轮快照与上轮完全相同/);
  assert.ok(prompt.endsWith('最终净 diff\n' + readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8')));
});

test('same-snapshot re-review without appeal omits the appeal-only guidance', async (t) => {
  const f = await ready(t, { enabled: true, display_name: 'MCP', adapter: 'mcp', server_name: 'audit', tool_name: 'readonly' });
  await f.action('record-review', { snapshotId: f.snapshotId, review: change });
  const { prompt } = await runThirdParty({ ...f, appeal: '   ' });
  assert.ok(prompt.includes(change.findings[0].issue));
  assert.doesNotMatch(prompt, /属申诉复核/);
  assert.ok(prompt.endsWith('最终净 diff\n' + readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8')));
});

test('CLI binds defaults and explicit overrides as literal argv on both sides of the template boundary', async (t) => {
  const f = await ready(t);
  const script = join(f.root, 'argv.mjs');
  const trace = join(f.root, 'args.json');
  writeFileSync(script, "import {writeFileSync} from 'node:fs';writeFileSync(process.env.TRACE, JSON.stringify(process.argv.slice(2)));console.log('VERDICT: PASS')");
  const args_template = [script, '{model}', '{effort}'];
  const settings = { ...cli, args_template, model: ' base model ', effort: ' low ', model_args: ['--model={model}/{model}'],
    effort_args: ['--effort', '{effort}'], extra_env: { TRACE: trace } };
  const set = () => configAction('set-reviewer', { reviewer: 'audit', settings });
  await set();
  const first = await runThirdParty({ ...f, model: '  ' });
  assert.deepEqual([first.verdict, first.model, first.effort], ['pass', 'base model', 'low']);
  assert.deepEqual(JSON.parse(readFileSync(trace)), ['{model}', '{effort}', '--model=base model/base model', '--effort', 'low']);
  args_template.push('--', '{prompt}', '--');
  settings.prompt_delivery = 'arg_inline';
  await set();
  const second = await runThirdParty({ ...f, model: ' $& v2 ', effort: ' high ' });
  assert.deepEqual([second.verdict, second.model, second.effort], ['pass', '$& v2', 'high']);
  const args = JSON.parse(readFileSync(trace));
  assert.deepEqual(args.slice(0, 6), ['{model}', '{effort}', '--model=$& v2/$& v2', '--effort', 'high', '--']);
  assert.match(args[6], /独立只读源码静态审查/);
  assert.deepEqual(args.slice(7), ['--']);
});

test('explicit unbound CLI model and effort consume a review_error before launch', async (t) => {
  const f = await ready(t);
  const trace = join(f.root, 'launched');
  await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli, args_template: ['-e',
    "require('node:fs').writeFileSync(process.env.TRACE, '')"], extra_env: { TRACE: trace } } });
  for (const key of ['model', 'effort']) {
    const review = await runThirdParty({ ...f, [key]: 'override' });
    assert.deepEqual([review.verdict, review.error_kind, review.timings_ms.process_ms], ['inconclusive', 'review_error', null]);
    assert.match(review.summary, new RegExp(key + '_args'));
    assert.equal(existsSync(trace), false);
  }
});

test('CLI label-only defaults and empty optional bindings add no arguments', async (t) => {
  const settings = { ...cli, model: 'label', effort_args: ['--effort', '{effort}'],
    args_template: ['-e', "require('node:assert/strict').equal(process.argv.length,1);console.log('VERDICT: PASS')"] };
  const f = await ready(t, settings);
  const review = await runThirdParty({ ...f, model: ' ', effort: ' ' });
  assert.deepEqual([review.verdict, review.model, review.effort], ['pass', 'label', null]);
});

test('Windows batch safety checks include CLI model arguments', { skip: process.platform !== 'win32' }, async (t) => {
  const f = await ready(t);
  const command = mockDsh(f.root, "console.log('VERDICT: PASS')");
  await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli, command, model_args: ['--model', '{model}'] } });
  const review = await runThirdParty({ ...f, model: '%PATH%' });
  assert.equal(review.error_kind, 'review_error');
  assert.match(review.summary, /Batch arguments/);
  assert.equal(review.timings_ms.process_ms, null);
});
