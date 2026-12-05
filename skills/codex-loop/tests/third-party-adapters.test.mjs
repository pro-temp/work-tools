import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import cliAdapter from '../scripts/lib/adapters/cli.mjs';
import dsh from '../scripts/lib/adapters/dsh-headless.mjs';
import { normalizeReceipt } from '../scripts/lib/review-receipt.mjs';
import { reviewSelection } from '../scripts/lib/third-party-runner.mjs';
import { cli, pass, profilePatch, temporary } from './fixture.mjs';

function adapterFixture(t) {
  const root = temporary(t);
  const runDir = join(root, 'run dir');
  mkdirSync(runDir);
  return { configDir: root, runDir, workDir: root, id: 'audit', diffFile: join(runDir, 'diff.patch'), prompt: 'review prompt 空格' };
}

const syncReviewer = { ...cli, adapter: 'dsh-headless', sync_profile: 'desktop', permission_mode: 'readonly', approval_policy: 'never' };

function prepare(adapter, reviewer, context, input = {}) {
  const metadata = adapter.resolveMetadata(reviewer, context);
  const selection = reviewSelection(input, metadata);
  const call = adapter.prepare(reviewer, { ...context, ...selection, metadata, input, env: { ...process.env, ...reviewer.extra_env } });
  return { ...call, ...selection };
}

function prepareDsh(t, context, options = {}, input = {}) {
  const call = prepare(dsh, { ...syncReviewer, ...options }, context, input);
  if (call.tempDir) t.after(() => rmSync(call.tempDir, { recursive: true, force: true }));
  const patches = call.args.filter((_, i) => call.args[i - 1] === '--patch').map(path => readFileSync(path, 'utf8'));
  assert.equal(call.stdin, context.prompt);
  return { ...call, patches };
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

test('sync_profile forwards only the raw LLM rows before the readonly patch and refreshes every round', (t) => {
  const f = adapterFixture(t);
  const home = join(f.configDir, 'extra DSH home');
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
  const policy = join(f.configDir, 'readonly policy.yml');
  const policyText = '- id: fs-sandbox\n  config:\n    permissionMode: readonly\n';
  writeFileSync(policy, policyText);
  const options = { patch_file: policy, extra_env: { DSH_HOME: home } };
  const call = prepareDsh(t, f, options);
  assert.deepEqual([call.model, call.effort], ['workbuddy/deepseek-v4.1-flash', 'max']);
  const overlay = call.args[3];
  assert.equal(call.env.DSH_HOME, home);
  assert.deepEqual(call.args, ['--profile', 'headless', '--patch', overlay, '--patch', policy, '--json',
    '--permission-mode', 'readonly', '--approval-policy', 'never', '-']);
  assert.deepEqual(call.patches, [pi + firstModel + native + account + '\n', policyText]);
  assert.equal(dirname(dirname(overlay)), realpathSync(tmpdir()));
  assert.match(basename(dirname(overlay)), /^codex-loop-dsh-/);
  const secondModel = "- id: 'agent-default-model' # changed in Desktop\n  config:\n    provider: magpie\n    model: second#route\n";
  writeFileSync(profile, pi + secondModel);
  const second = prepareDsh(t, f, options);
  assert.deepEqual([second.model, second.effort], ['second#route', null]);
  assert.equal(second.patches[0], pi + secondModel + native + account + '\n');
});

test('home overrides the complete sync config; a disabled-only home row preserves the desktop selection', (t) => {
  const f = adapterFixture(t);
  const home = process.env.DSH_HOME;
  const desktop = '- id: agent-default-model\n  config:\n    provider: test\n    model: desktop\n    reasoningEffort: max\n';
  writeFileSync(profilePatch(home), desktop);
  const homeFile = join(home, 'cordis.patch.yml');
  const override = '- id: agent-default-model\n  config:\n    provider: test\n    model: home\n';
  writeFileSync(homeFile, override);
  const options = { extra_env: { DSH_HOME: '   ' } };
  const first = prepareDsh(t, f, options);
  assert.deepEqual([first.model, first.effort], ['home', null]);
  assert.deepEqual(first.patches, [desktop + override]);
  assert.equal(first.env.DSH_HOME, home);
  const disabledOnly = '- id: agent-default-model\n  disabled: false\n';
  writeFileSync(homeFile, disabledOnly);
  const second = prepareDsh(t, f, options);
  assert.deepEqual([second.model, second.effort], ['desktop', 'max']);
  assert.deepEqual(second.patches, [desktop + disabledOnly]);
});

test('explicit overrides follow the sync and review patches and replace only the effective selection', (t) => {
  const f = adapterFixture(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: agent-default-model\n  config:\n    provider: desktop\n    model: desktop\n    reasoningEffort: max\n');
  const policy = join(f.configDir, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config:\n    provider: review-route\n    model: pinned\n');
  const options = { patch_file: policy };
  const first = prepareDsh(t, f, options);
  assert.deepEqual([first.model, first.effort], ['pinned', null]);
  Object.assign(options, { model: ' from-config ', effort: 'high' });
  const { args, patches, model, effort } = prepareDsh(t, f, options, { effort: ' low ' });
  assert.deepEqual([model, effort], ['from-config', 'low']);
  const override = join(dirname(args[3]), 'override.patch.yml');
  assert.deepEqual(args.slice(2, 9), ['--patch', args[3], '--patch', policy, '--patch', override, '--json']);
  assert.equal(patches[2], '- id: agent-default-model\n  config:\n    provider: "review-route"\n    model: "from-config"\n    reasoningEffort: "low"\n');
});

test('effort alone retains Desktop provider and model, and blank flags keep the original overlay', (t) => {
  const f = adapterFixture(t);
  const desktop = '- id: agent-default-model\n  config: {provider: "via: #1", model: desktop, reasoningEffort: high}\n';
  writeFileSync(profilePatch(process.env.DSH_HOME), desktop);
  const first = prepareDsh(t, f, {}, { effort: ' low ' });
  assert.deepEqual(first.patches, [desktop,
    '- id: agent-default-model\n  config:\n    provider: "via: #1"\n    model: "desktop"\n    reasoningEffort: "low"\n']);
  assert.equal(first.effort, 'low');
  const blank = prepareDsh(t, f, {}, { model: ' ', effort: ' ' });
  assert.equal(blank.effort, 'high');
  assert.deepEqual(blank.patches, [desktop]);
});

test('reviewer settings use the patch provider and a one-shot model remains a single quoted YAML scalar', (t) => {
  const f = adapterFixture(t);
  const policy = join(f.configDir, 'review.yml');
  const policyText = '- id: agent-default-model\n  config: {provider: review-route, model: base}\n';
  writeFileSync(policy, policyText);
  const options = { sync_profile: null, patch_file: policy, model: ' config-model ', effort: ' high ' };
  const first = prepareDsh(t, f, options);
  assert.deepEqual([first.model, first.effort], ['config-model', 'high']);
  assert.deepEqual(first.patches, [policyText,
    '- id: agent-default-model\n  config:\n    provider: "review-route"\n    model: "config-model"\n    reasoningEffort: "high"\n']);
  const model = 'quote"\\line\n- id: llm-pi-ai #\u0085more';
  const second = prepareDsh(t, f, options, { model });
  assert.deepEqual([second.model, second.effort], [model, 'high']);
  const [, patch] = second.patches;
  const lines = patch.trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.equal(JSON.parse(lines[3].slice('    model: '.length)), model);
});

test('an explicit model needs a provider in the effective config, even when an earlier layer has one', (t) => {
  const f = adapterFixture(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: agent-default-model\n  config: {provider: desktop, model: base}\n');
  const policy = join(f.configDir, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config: {model: pinned}\n');
  assert.throws(() => prepareDsh(t, f, { patch_file: policy }, { model: 'single' }), /provider.*sync_profile.*patch_file/);
});

test('a system temp directory inside RunDir cannot receive a provider overlay', (t) => {
  const f = adapterFixture(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: llm-pi-ai\n  config:\n    apiKey: fixture-secret\n');
  const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const previous = process.env[key];
  process.env[key] = f.runDir;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  assert.throws(() => prepareDsh(t, f), /temporary directory outside RunDir/);
  assert.ok(readdirSync(f.runDir).every((name) => !name.startsWith('codex-loop-dsh-')));
  const policy = join(f.configDir, 'review.yml');
  writeFileSync(policy, '- id: agent-default-model\n  config: {provider: review-route, model: base}\n');
  assert.throws(() => prepareDsh(t, f, { sync_profile: null, patch_file: policy }, { model: 'explicit' }), /temporary directory outside RunDir/);
  assert.deepEqual(readdirSync(f.runDir), []);
});

test('an unrelated sync profile creates no temporary patch', t => {
  const f = adapterFixture(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), '- id: ui-desktop\n  config: {}\n');
  const call = prepareDsh(t, f);
  assert.equal(call.tempDir, undefined);
  assert.deepEqual([call.model, call.effort], [null, null]);
  assert.deepEqual(call.args, ['--profile', 'headless', '--json', '--permission-mode', 'readonly', '--approval-policy', 'never', '-']);
});

test('CLI binds defaults and explicit overrides as literal argv on both sides of the template boundary', t => {
  const f = adapterFixture(t);
  const args_template = ['{model}', '{effort}'];
  const settings = { ...cli, args_template, model: ' base model ', effort: ' low ', model_args: ['--model={model}/{model}'],
    effort_args: ['--effort', '{effort}'] };
  const first = prepare(cliAdapter, settings, f, { model: '  ' });
  assert.deepEqual([first.model, first.effort], ['base model', 'low']);
  assert.deepEqual(first.args, ['{model}', '{effort}', '--model=base model/base model', '--effort', 'low']);
  args_template.push('--', '{prompt}', '--');
  settings.prompt_delivery = 'arg_inline';
  const second = prepare(cliAdapter, settings, f, { model: ' $& v2 ', effort: ' high ' });
  assert.deepEqual([second.model, second.effort], ['$& v2', 'high']);
  assert.deepEqual(second.args, ['{model}', '{effort}', '--model=$& v2/$& v2', '--effort', 'high', '--', f.prompt, '--']);
});

test('CLI rejects each explicit unbound override before launch', t => {
  const f = adapterFixture(t);
  for (const key of ['model', 'effort']) {
    assert.throws(() => prepare(cliAdapter, cli, f, { [key]: 'override' }), new RegExp(key + '_args'));
  }
});

test('CLI label-only defaults and empty optional bindings add no arguments', t => {
  const settings = { ...cli, model: 'label', effort_args: ['--effort', '{effort}'] };
  const call = prepare(cliAdapter, settings, adapterFixture(t), { model: ' ', effort: ' ' });
  assert.deepEqual([call.model, call.effort, call.args], ['label', null, []]);
  assert.equal(cliAdapter.parseOutput('VERDICT: PASS', '').receipt.verdict, 'pass');
});
