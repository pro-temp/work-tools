import assert from 'node:assert/strict';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { configAction } from '../scripts/lib/config.mjs';
import { readGate } from '../scripts/lib/gate.mjs';
import dsh from '../scripts/lib/adapters/dsh-headless.mjs';
import { runThirdParty } from '../scripts/lib/third-party-runner.mjs';
import { assessment, change, cli, pass, profilePatch, ready, repo } from './fixture.mjs';

const rubric = readFileSync(new URL('../references/review-rubric.md', import.meta.url), 'utf8');
const reportGate = /<!-- codex-loop:evidence-gate:start -->([\s\S]*?)<!-- codex-loop:evidence-gate:end -->/.exec(rubric)[1].trim();
const mcp = { enabled: true, display_name: 'MCP', adapter: 'mcp', server_name: 'audit', tool_name: 'readonly' };
const assets = 'src/main/resources/static/';

function assertReviewPrompt(prompt, patch) {
  assert.equal(prompt.split(reportGate).length, 2);
  assert.match(prompt, /输出格式二选一，不要混用/);
  assert.match(prompt, /不要在 JSON 前后附加说明或 VERDICT: 行/);
  assert.match(prompt, /纯文本格式[\s\S]*VERDICT: PASS、VERDICT: CHANGES_REQUESTED 或 VERDICT: INCONCLUSIVE/);
  assert.ok(prompt.endsWith('最终净 diff\n' + patch));
}

test('CLI reviewer receives only its explicitly configured TypeSafe credential', async t => {
  const f = await ready(t);
  process.env.TYPESAFE_API_KEY = 'parent-only';
  const script = join(f.root, 'reviewer.mjs');
  writeFileSync(script, "const ok = process.env.TYPESAFE_API_KEY === process.argv[2]; console.log(ok ? 'VERDICT: PASS' : 'VERDICT: INCONCLUSIVE');");
  const settings = { ...cli, args_template: [script] };
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  assert.equal((await runThirdParty(f)).verdict, 'pass');
  settings.args_template.push('reviewer-only');
  settings.extra_env = { TYPESAFE_API_KEY: 'reviewer-only' };
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  assert.equal((await runThirdParty(f)).verdict, 'pass');
  assert.equal(process.env.TYPESAFE_API_KEY, 'parent-only');
  assert.doesNotMatch(JSON.stringify(readGate(f.runDir)), /parent-only|reviewer-only/);
});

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

async function configureCliTrace(f) {
  const trace = join(f.root, 'invocation.json');
  const mock = join(f.root, 'review cli.mjs');
  writeFileSync(mock, `
    import { readFileSync, writeFileSync } from 'node:fs';
    const [trace, file] = process.argv.slice(2);
    writeFileSync(trace, JSON.stringify({ file, patch: readFileSync(file, 'utf8'), prompt: readFileSync(0, 'utf8') }));
    console.log('VERDICT: PASS');
  `);
  await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli, args_template: [mock, trace, '{diff_file}'] } });
  return () => JSON.parse(readFileSync(trace));
}

async function lockReview({ action, runDir, workDir }) {
  await action('check-config', { runDir });
  const { snapshot_id: snapshotId, score_context_id: scoreContextId } = await action('snapshot', { runDir });
  await action('record-score', { runDir, snapshotId, scoreContextId, assessment });
  return { runDir, workDir, snapshotId };
}

async function buildChanges(t) {
  const f = repo(t);
  await configAction('set-gate', { gate: { score_exclude_globs: [assets + '**'] } });
  mkdirSync(join(f.workDir, assets), { recursive: true });
  f.write('tracked', 'production change\n');
  f.write(assets + 'app.abc.js', 'minified bundle\n');
  f.write(assets + 'ui.woff', Buffer.from([0, 1, 2, 255]));
  return f;
}

function assertFilteredReview(f, prompt) {
  const patch = readFileSync(join(f.runDir, 'score-diff.patch'));
  const stat = readFileSync(join(f.runDir, 'score-diff-stat.txt'), 'utf8').trimEnd();
  assertReviewPrompt(prompt, patch.toString());
  assert.match(patch.toString(), /\+production change/);
  assert.match(stat, /tracked/);
  assert.doesNotMatch(stat + patch, /static/);
  assert.ok(prompt.includes('改动概览\n' + stat + '\n\n已按排除规则省略 2 个文件（+1/-0 行）'));
  assert.match(prompt, /终检仍覆盖完整快照/);
  assert.ok(prompt.includes(assets + 'app.abc.js') && prompt.includes(assets + 'ui.woff'));
  assert.doesNotMatch(prompt, /minified bundle|GIT binary patch|另有 .*条路径/);
  assert.deepEqual(readFileSync(join(f.runDir, 'third-party-review-1.patch')), patch);
}

test('CLI uses the same filtered patch for {diff_file}, prompt and archive while PASS binds all bytes', async t => {
  const f = await buildChanges(t);
  const invocation = await configureCliTrace(f);
  const review = await runThirdParty(await lockReview(f));
  assert.equal(review.verdict, 'pass', review.summary);
  const { file, patch, prompt } = invocation();
  assert.equal(file, join(f.runDir, 'score-diff.patch'));
  assert.equal(patch, readFileSync(file, 'utf8'));
  assertFilteredReview(f, prompt);
  assert.equal((await f.action('finalize')).ok, true);
  f.write(assets + 'ui.woff', Buffer.from([0, 1, 3, 255]));
  assert.equal((await f.action('finalize')).ok, false);
});

test('DSH receives the filtered overview, exclusion list and diff over stdin', async t => {
  const f = await buildChanges(t);
  const { invocation } = await configureSync(f, { sync_profile: null });
  const review = await runThirdParty(await lockReview(f));
  assert.equal(review.verdict, 'pass', review.summary);
  const { prompt } = invocation();
  assert.ok(prompt.includes(dsh.promptHint()));
  assertFilteredReview(f, prompt);
});

test('MCP compares only the two filtered patches when a build changes its hash', async t => {
  const f = await buildChanges(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: mcp });
  const first = await lockReview(f);
  const handoff = await runThirdParty(first);
  assertFilteredReview(f, handoff.prompt);
  await f.action('record-review', { snapshotId: first.snapshotId, review: change });
  renameSync(join(f.workDir, assets, 'app.abc.js'), join(f.workDir, assets, 'app.xyz.js'));
  f.write(assets + 'ui.woff', Buffer.from([0, 9]));
  f.write('tracked', 'fixed\n');
  const second = await f.action('snapshot');
  unlinkSync(join(f.runDir, 'score-diff-stat.txt'));
  const { prompt } = await runThirdParty({ ...f, snapshotId: second.snapshot_id });
  const patch = readFileSync(second.score_diff_file);
  assertReviewPrompt(prompt, patch.toString());
  assert.match(prompt, /改动概览\ntracked\n\n已按排除规则/);
  assert.ok(prompt.includes(assets + 'app.xyz.js'));
  assert.doesNotMatch(prompt, /app\.abc\.js|minified bundle|GIT binary patch/);
  const comparison = prompt.slice(prompt.indexOf('上轮→本轮补丁有变化的文件'));
  assert.match(comparison, /新增\n（无）\n\n移出\n（无）\n\n补丁内容变化\ntracked\n/);
  assert.doesNotMatch(comparison, /static|完整净 diff/);
  assert.deepEqual(readFileSync(join(f.runDir, 'third-party-review-2.patch')), patch);
});

test('review keeps attribution warnings and limits only the displayed exclusion list to 50 paths', async t => {
  const f = repo(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: mcp });
  await configAction('set-gate', { gate: { score_exclude_globs: [assets + '**'] } });
  mkdirSync(join(f.workDir, assets), { recursive: true });
  const paths = Array.from({ length: 52 }, (_, i) => assets + 'chunk-' + String(i).padStart(2, '0') + '.js');
  f.write(paths[0], 'old bundle\n');
  f.git('add', paths[0]);
  f.write('existing.txt', 'before the task\n');
  await f.action('capture-baseline');
  for (const path of paths) f.write(path, 'new bundle\n');
  f.write('tracked', 'review this\n');
  const { prompt } = await runThirdParty(await lockReview(f));
  const metrics = readGate(f.runDir).volume_metrics;
  assert.deepEqual(metrics.excluded_from_scoring.paths, paths);
  const stat = readFileSync(join(f.runDir, 'score-diff-stat.txt'), 'utf8').trimEnd();
  assert.match(stat, /Existing untracked path "existing\.txt"/);
  assert.ok(prompt.includes('改动概览\n' + stat + '\n\n已按排除规则省略 52 个文件（+52/-1 行）'));
  assert.deepEqual(prompt.match(/src\/main\/resources\/static\/chunk-\d+\.js/g), paths.slice(0, 50));
  assert.match(prompt, /另有 2 条路径未列出/);
  assert.doesNotMatch(prompt, /old bundle|new bundle/);
});

test('a zero cutoff can review an empty filtered patch with an empty or missing stat', async t => {
  const f = await buildChanges(t);
  f.write('tracked', 'start\n');
  await configAction('set-reviewer', { reviewer: 'audit', settings: mcp });
  await configAction('set-gate', { gate: { threshold: 0 } });
  await f.action('check-config');
  const { snapshot_id: snapshotId } = await f.action('snapshot');
  assert.equal((await f.action('assess', { snapshotId })).next_action, 'run_review');
  const first = await runThirdParty(f);
  assertReviewPrompt(first.prompt, '');
  assert.match(first.prompt, /改动概览\n（无）\n\n已按排除规则省略 2 个文件/);
  assert.equal(readFileSync(join(f.runDir, 'third-party-review-1.patch')).length, 0);
  await f.action('record-review', { snapshotId, review: change });
  unlinkSync(join(f.runDir, 'score-diff-stat.txt'));
  const second = await runThirdParty(f);
  assertReviewPrompt(second.prompt, '');
  assert.match(second.prompt, /改动概览\n（无）\n\n已按排除规则省略 2 个文件/);
});

test('full workspace and patch are checked before filtered patch integrity, without reserving a round', async t => {
  const f = await buildChanges(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: mcp });
  const input = await lockReview(f);
  const before = readGate(f.runDir);
  const fullFile = join(f.runDir, 'final-diff.patch');
  const full = readFileSync(fullFile);
  const scoreFile = join(f.runDir, 'score-diff.patch');
  const filtered = readFileSync(scoreFile);
  const reject = async reason => {
    await assert.rejects(runThirdParty(input), reason);
    assert.deepEqual(readGate(f.runDir), before);
    assert.equal(existsSync(join(f.runDir, 'third-party-review-1.patch')), false);
  };
  writeFileSync(scoreFile, full);
  writeFileSync(fullFile, filtered);
  await reject(/final-diff\.patch/);
  writeFileSync(fullFile, full);
  f.write(assets + 'app.abc.js', 'rebuilt\n');
  await reject(/Stale workspace/);
  f.write(assets + 'app.abc.js', 'minified bundle\n');
  await reject(/score-diff\.patch/);
  unlinkSync(scoreFile);
  await reject(/score-diff\.patch/);
  writeFileSync(scoreFile, filtered);
  assert.equal((await runThirdParty(input)).round, 1);
});

test('CLI with no matching rule receives the original prompt, full stat, file and archive byte for byte', async t => {
  const f = repo(t);
  f.write('tracked', 'production only\n');
  const invocation = await configureCliTrace(f);
  const first = await lockReview(f);
  assert.equal((await runThirdParty(first)).verdict, 'pass');
  const original = invocation();
  assert.equal(original.file, join(f.runDir, 'final-diff.patch'));
  assertReviewPrompt(original.prompt, original.patch);
  assert.ok(original.prompt.includes(readFileSync(join(f.runDir, 'diff-stat.txt'), 'utf8').trimEnd()));
  assert.doesNotMatch(original.prompt, /排除规则|终检仍覆盖/);
  await configAction('set-gate', { gate: { score_exclude_globs: [assets + '**'] } });
  const second = await lockReview({ ...f, runDir: join(f.root, 'no hits') });
  assert.equal(second.snapshotId, first.snapshotId);
  assert.equal((await runThirdParty(second)).verdict, 'pass');
  assert.deepEqual(invocation(), { ...original, file: join(second.runDir, 'final-diff.patch') });
  for (const { runDir } of [first, second]) {
    assert.deepEqual(readFileSync(join(runDir, 'third-party-review-1.patch')), readFileSync(join(runDir, 'final-diff.patch')));
  }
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
  assert.deepEqual(invocation().pending, [retry.model, retry.effort]);
  assert.equal(existsSync(dirname(invocation().args[5])), false);
  assert.deepEqual(invocation().patches, [policyText, '- id: agent-default-model\n  config:\n    provider: "review-route"\n    model: "single"\n']);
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
      assert.match(text, /独立只读源码静态审查/);
      assert.equal(text.split(${JSON.stringify(reportGate)}).length, 2);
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
  const home = join(f.root, 'extra DSH home');
  const desktop = profilePatch(home);
  writeFileSync(desktop, '- id: llm-pi-ai\n  config: {apiKey: fixture-secret}\n- id: agent-default-model\n  config: {model: desktop, reasoningEffort: max}\n');
  const homeFile = join(home, 'cordis.patch.yml');
  writeFileSync(homeFile, '- id: agent-default-model\n  disabled: false\n');
  const { settings, invocation } = await configureSync(f, { extra_env: { MOCK_EXIT: '7', DSH_HOME: home } });
  const first = await runThirdParty(f);
  assert.deepEqual([first.verdict, first.error_kind, first.findings], ['inconclusive', 'process_error', []]);
  assert.deepEqual([first.model, first.effort], ['desktop', 'max']);
  assert.deepEqual(invocation().pending, [first.model, first.effort]);
  assert.equal(invocation().home, home);
  assert.equal(existsSync(dirname(invocation().args[3])), false);
  assert.ok(invocation().prompt.includes(dsh.promptHint()));
  writeFileSync(homeFile, '- id: agent-default-model\n  config: {model: second#route}\n');
  const initialPrompt = invocation().prompt;
  assertReviewPrompt(initialPrompt, readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8'));
  settings.extra_env.MOCK_EXIT = '0';
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  const retry = await runThirdParty(f);
  assert.deepEqual([retry.round, retry.verdict, retry.snapshot_id], [2, 'pass', first.snapshot_id]);
  assert.deepEqual([retry.model, retry.effort], ['second#route', null]);
  assert.ok(!('metrics' in retry));
  assert.deepEqual(invocation().pending, [retry.model, retry.effort]);
  assert.equal(existsSync(dirname(invocation().args[3])), false);
  assert.deepEqual(readGate(f.runDir).third_party_reviews, [first, retry]);
  for (const name of readdirSync(f.runDir)) {
    assert.doesNotMatch(name, /overlay|cordis|\.yml$/);
    assert.doesNotMatch(readFileSync(join(f.runDir, name), 'utf8'), /fixture-secret/);
  }
  assert.equal(invocation().prompt, initialPrompt);
  assert.doesNotMatch(initialPrompt, /申诉复核|上轮发现|上轮阻断项/);
});

test('a missing or malformed report gate leaves the independent review ledger intact', async t => {
  const f = await ready(t);
  const installed = join(f.root, 'installed');
  const lib = join(installed, 'scripts/lib');
  cpSync(new URL('../scripts/lib/', import.meta.url), lib, { recursive: true });
  const { runThirdParty: runInstalled } = await import(pathToFileURL(join(lib, 'third-party-runner.mjs')));
  const file = join(installed, 'references/review-rubric.md');
  mkdirSync(dirname(file));
  const before = readGate(f.runDir);
  const start = '<!-- codex-loop:evidence-gate:start -->';
  const end = '<!-- codex-loop:evidence-gate:end -->';
  for (const [content, reason] of [
    [null, /ENOENT/],
    [end, /found \[end\]/],
    [start + start + end, /found \[start, start, end\]/],
    [end + start, /found \[end, start\]/],
    [start + '\r\n \t' + end, /empty/i],
  ]) {
    if (content !== null) writeFileSync(file, content);
    await assert.rejects(runInstalled(f), error => {
      assert.ok(error.message.includes(file), error.message);
      assert.match(error.message, reason);
      return true;
    });
    assert.deepEqual(readGate(f.runDir), before);
  }
});

test('MCP handoff pins snapshot and fingerprint; no parallel handoff or stale receipt', async (t) => {
  const f = await ready(t, mcp);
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
  assertReviewPrompt(handoff.prompt, original.toString('utf8'));
  assert.doesNotMatch(handoff.prompt, /上轮|复审|申诉/);
  assert.ok(handoff.prompt.includes(f.workDir));
  assert.ok(handoff.prompt.includes(readFileSync(join(f.runDir, 'diff-stat.txt'), 'utf8').trimEnd()));
  assert.match(handoff.prompt, /同一步并行批量读取/);
  assert.doesNotMatch(handoff.prompt, /pwsh|Get-ChildItem|Select-String/);
  assert.ok(!handoff.prompt.includes(assessment.rationale) && !handoff.prompt.includes(assessment.watch_points[0]));
  await assert.rejects(runThirdParty(f), /outstanding MCP/);
  await assert.rejects(f.action('assess', { snapshotId: f.snapshotId }), /outstanding MCP/);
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
  assertReviewPrompt(second.prompt, original.toString('utf8'));
  f.write('tracked', 'touched by MCP\n');
  assert.equal((await f.action('record-review', { snapshotId: f.snapshotId, review: pass })).error_kind, 'workspace_tampered');
  await assert.rejects(runThirdParty(f), /Two review rounds/);
});

test('changed snapshot groups added, removed, modified and identical file patches ahead of the full diff', async (t) => {
  const f = await ready(t, mcp);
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
  const f = await ready(t, mcp);
  await f.action('record-review', { snapshotId: f.snapshotId, review: change });
  f.write('tracked', 'fixed\n');
  const second = await f.action('snapshot');
  const { prompt } = await runThirdParty({ ...f, snapshotId: second.snapshot_id });
  assert.ok(prompt.includes(change.findings[0].issue));
  assert.doesNotMatch(prompt, /与上轮补丁完全一致的文件|本轮快照与上轮完全相同/);
  assert.ok(prompt.endsWith('最终净 diff\n' + readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8')));
});

test('same-snapshot re-review without appeal omits the appeal-only guidance', async (t) => {
  const f = await ready(t, mcp);
  await f.action('record-review', { snapshotId: f.snapshotId, review: change });
  const { prompt } = await runThirdParty({ ...f, appeal: '   ' });
  assert.ok(prompt.includes(change.findings[0].issue));
  assert.doesNotMatch(prompt, /属申诉复核/);
  assert.ok(prompt.endsWith('最终净 diff\n' + readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8')));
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
