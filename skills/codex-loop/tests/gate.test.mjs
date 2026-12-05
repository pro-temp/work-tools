import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { configAction } from '../scripts/lib/config.mjs';
import { gateAction, readGate } from '../scripts/lib/gate.mjs';
import { computeSnapshot, volumeScore, workspaceFingerprint } from '../scripts/lib/review-snapshot.mjs';
import { assessment, change, cli, jevResponse, mockJev, pass, profilePatch, ready, repo, temporary } from './fixture.mjs';

async function jevGate(t, gate = {}) {
  const f = repo(t);
  const mock = await mockJev(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: cli });
  await configAction('set-gate', { gate: { assessor_provider: 'typesafe', jev_api_key: 'fixture-secret', jev_endpoint: mock.endpoint, ...gate } });
  const checked = await f.action('check-config');
  assert.doesNotMatch(JSON.stringify(checked) + readFileSync(join(f.runDir, 'gate-state.json')), /fixture-secret|jev_api_key|jev_endpoint|jev_timeout_sec/);
  f.write('tracked', 'new line\n');
  const { snapshot_id } = await f.action('snapshot');
  const assess = (input = {}) => f.action('assess', { snapshotId: snapshot_id, task: '核对目标与验收', ...input });
  return { ...f, mock, assess, snapshotId: snapshot_id };
}

test('Jev uses one typed request, commits discrete scores, and never re-assesses a locked gate', async t => {
  const f = await jevGate(t, { jev_model: 'jev-latest' });
  process.env.TYPESAFE_API_KEY = 'environment-secret';
  const response = jevResponse(1, 0);
  response.answers.scope.confidence = 0.8;
  response.usage.private = 'fixture-secret';
  f.mock.reply = (_req, res) => res.end(JSON.stringify(response));
  const low = await f.assess();
  assert.deepEqual([low.assessed, low.next_action, low.assessment.confidence, low.assessment.decision], [true, 'finalize', 'high', 'skip_low']);
  const a = low.assessment.assessor;
  assert.deepEqual([a.provider, a.model, a.response_model, a.fallback_reason], ['typesafe', 'jev-latest', response.model, null]);
  assert.ok(a.latency_ms >= 0);
  assert.deepEqual(a.usage, { input_tokens: 150, output_tokens: 12 });
  assert.deepEqual(a.raw_confidence, { scope: 0.8, risk: 0.95, needs_caller_context: 0 });
  assert.deepEqual(readGate(f.runDir).assessment, low.assessment);
  const [{ body, method, headers }] = f.mock.requests;
  assert.equal(method, 'POST');
  assert.equal(headers.authorization, 'Bearer fixture-secret');
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers['typesafe-danger-zone-long-context'], undefined);
  assert.equal(body.model, 'jev-latest');
  assert.equal(body.state.task, '核对目标与验收');
  assert.equal(body.state.snapshot_id, f.snapshotId);
  assert.match(body.state.diff, /\+new line/);
  assert.match(body.state.diff_stat, /tracked/);
  assert.deepEqual(body.state.volume_metrics, { lines: 2, files: 1, volume: 0 });
  assert.deepEqual(Object.keys(body.questions.scope.criteria), ['0', '1', '2', '3']);
  assert.deepEqual(Object.keys(body.questions.risk.criteria), ['0', '1', '2', '3', '4']);
  assert.equal((await f.action('finalize')).ok, true);
  await configAction('set-gate', { gate: { jev_long_context: true, jev_api_key: null } });
  await f.action('check-config');
  const high = jevResponse(3, 3);
  high.answers.touches_money_or_inventory.noul = 1;
  f.mock.reply = (_req, res) => res.end(JSON.stringify(high));
  const triggered = await f.assess();
  assert.equal(triggered.next_action, 'run_review');
  assert.ok(triggered.assessment.watch_points.includes('金额或库存'));
  assert.equal(f.mock.requests[1].headers['typesafe-danger-zone-long-context'], 'true');
  assert.equal(f.mock.requests[1].headers.authorization, 'Bearer environment-secret');
  const locked = readGate(f.runDir);
  assert.equal(locked.gate_locked, true);
  assert.deepEqual(await f.assess(), { ok: true, assessed: false, next_action: 'already_locked', snapshot_id: f.snapshotId, reason: 'gate_locked' });
  assert.deepEqual(readGate(f.runDir), locked);
  assert.equal(f.mock.requests.length, 2);
  assert.doesNotMatch(JSON.stringify(locked), /fixture-secret|environment-secret/);
  await f.action('record-review', { snapshotId: f.snapshotId, review: pass });
  await assert.rejects(f.assess(), /already finalized/);
});

test('preflight rejects stale or tampered snapshots and routes local fallbacks without sending or writing', async t => {
  const f = await jevGate(t, { assessor_provider: 'subagent' });
  const retry = async (reason, input) => {
    const before = readGate(f.runDir);
    assert.deepEqual(await f.assess(input), { ok: true, assessed: false, next_action: 'run_subagent',
      snapshot_id: input?.snapshotId ?? f.snapshotId, fallback_reason: reason });
    assert.deepEqual(readGate(f.runDir), before);
  };
  await assert.rejects(f.assess({ snapshotId: '' }), /Missing or stale/);
  await assert.rejects(f.assess({ snapshotId: 'other' }), /stale/);
  await retry('provider_not_enabled');
  await configAction('set-gate', { gate: { assessor_provider: 'typesafe', jev_api_key: null } });
  await f.action('check-config');
  await retry('missing_api_key');
  process.env.TYPESAFE_API_KEY = 'test-credential';
  await retry('context_budget_exceeded', { task: '验'.repeat(11000) });
  await assert.rejects(f.assess({ task: '' }), /Task/);
  f.write('existing', 'untracked');
  await f.action('capture-baseline');
  const warned = await f.action('snapshot');
  assert.ok(warned.attribution_warnings.length);
  await retry('attribution_warnings', { snapshotId: warned.snapshot_id });
  writeFileSync(join(f.runDir, 'final-diff.patch'), 'tampered');
  await assert.rejects(f.assess({ snapshotId: warned.snapshot_id }), /final-diff.patch/);
  await f.action('close-by-user', { reason: 'explicit acceptance' });
  await assert.rejects(f.assess({ snapshotId: warned.snapshot_id }), /already finalized/);
  assert.equal(f.mock.requests.length, 0);
});

test('Jev strips Git binary bodies, preserves adjacent text diffs, and defers opaque binaries', async t => {
  const f = await jevGate(t, { jev_long_context: true });
  f.write('asset.png', Buffer.from([0, 1, 0, 255]));
  const snap = await f.action('snapshot');
  assert.equal((await f.assess({ snapshotId: snap.snapshot_id, task: 'x'.repeat(35000) })).assessed, true);
  const { diff } = f.mock.requests[0].body.state;
  assert.match(diff, /asset\.png/);
  assert.match(diff, /二进制文件内容已省略/);
  assert.match(diff, /\+new line/);
  assert.doesNotMatch(diff, /literal \d|GIT binary patch/);
  assert.equal((await f.assess({ snapshotId: snap.snapshot_id, task: 'x'.repeat(262000) })).fallback_reason, 'context_budget_exceeded');
  f.write('change.bin', Buffer.from([0, 2]));
  const opaque = await f.action('snapshot');
  assert.equal((await f.assess({ snapshotId: opaque.snapshot_id })).fallback_reason, 'binary_context_required');
  assert.equal(f.mock.requests.length, 1);
});

test('Jev errors and uncertain answers defer exactly once without modifying the ledger', async t => {
  const f = await jevGate(t, { jev_timeout_sec: 1 });
  let requests = 0;
  const before = readGate(f.runDir);
  const check = async reason => {
    assert.deepEqual(await f.assess(), { ok: true, assessed: false, next_action: 'run_subagent', snapshot_id: f.snapshotId, fallback_reason: reason });
    assert.deepEqual(readGate(f.runDir), before);
    assert.equal(f.mock.requests.length, ++requests);
  };
  for (const [code, reason] of [[401, 'auth_error'], [429, 'rate_limited'], [500, 'http_error']]) {
    f.mock.reply = (_req, res) => { res.writeHead(code); res.end('fixture-secret'); };
    await check(reason);
  }
  f.mock.reply = req => req.socket.destroy();
  await check('network_error');
  f.mock.reply = (_req, res) => { res.writeHead(200); res.write('{'); };
  await check('timeout');
  f.mock.reply = (_req, res) => res.end('<html>');
  await check('invalid_response');
  for (const [reason, setup] of [
    ['invalid_response', a => { delete a.touches_auth_or_permission; }],
    ['invalid_response', a => { a.scope.type = 'score'; }],
    ['invalid_response', a => { a.scope.choice = 0; }],
    ['invalid_response', a => { a.touches_money_or_inventory.noul = 1.01; }],
    ['invalid_response', a => { a.risk.confidence = null; }],
    ['invalid_response', a => { delete a.risk.probabilities[4]; }],
    ['invalid_response', a => { a.risk.probabilities[3] = -0.2; }],
    ['invalid_response', a => { a.risk.probabilities[3] = 0.5; }],
    ['needs_caller_context', a => { a.needs_caller_context.noul = 0.6; }],
    ['low_confidence_borderline', a => { a.scope.confidence = 0.549; }],
    ['high_risk_probability_mass', a => { a.risk.probabilities = { 0: 0.1, 1: 0.1, 2: 0.45, 3: 0.2, 4: 0.15 }; }],
    ['needs_high_risk_path_evidence', a => { a.risk = jevResponse(0, 3).answers.risk; }],
  ]) {
    const result = jevResponse(0, 2);
    setup(result.answers);
    f.mock.reply = (_req, res) => res.end(JSON.stringify(result));
    await check(reason);
  }
  const medium = jevResponse(0, 2);
  medium.answers.scope.confidence = 0.55;
  medium.answers.risk.probabilities = { 0: 0.002, 1: 0.123, 2: 0.752, 3: 0.123, 4: 0.002 }; // 5-bucket decimal rounding (sum 1.002)
  f.mock.reply = (_req, res) => res.end(JSON.stringify(medium));
  assert.equal((await f.assess()).assessment.confidence, 'medium');
  f.write('tracked', 'edited after snapshot');
  assert.equal((await f.action('finalize')).ok, false);
});

test('assess releases the lock during HTTP and discards results after concurrent edits', async t => {
  const f = await jevGate(t);
  const inFlight = Promise.withResolvers();
  f.mock.reply = (_req, res) => inFlight.resolve(res);
  const pending = f.assess();
  const response = await inFlight.promise;
  const assessor = { provider: 'subagent', model: 'flash', latency_ms: 4200, fallback_reason: 'needs_caller_context' };
  await f.action('record-score', { snapshotId: f.snapshotId, assessment: { ...assessment, assessor: { ...assessor, jev_api_key: 'omitted' } } });
  response.end(JSON.stringify(jevResponse()));
  await assert.rejects(pending, /Gate changed/);
  assert.deepEqual(readGate(f.runDir).assessment.assessor, assessor);
  for (const invalid of [null, { provider: 'other' }, { ...assessor, latency_ms: -1 }, { ...assessor, usage: { input_tokens: 'secret' } },
    { ...assessor, raw_confidence: { scope: 2 } }]) {
    await assert.rejects(f.action('record-score', { snapshotId: f.snapshotId, assessment: { ...assessment, assessor: invalid } }), /Invalid assessor/);
  }
});

test('unconfigured / disabled needs neither a Git root nor an assessor or executable', async (t) => {
  const root = temporary(t);
  const runDir = join(root, 'ledger');
  assert.equal((await gateAction('finalize', { runDir })).ok, false);
  assert.equal((await gateAction('check-config', {})).reason, 'skipped_unconfigured');
  assert.equal(existsSync(runDir), false);
  const settings = { ...cli, enabled: false, command: join(root, 'missing') };
  await configAction('set-reviewer', { reviewer: 'A', settings });
  assert.equal((await gateAction('check-config', { runDir })).should_skip, true);
  assert.equal((await gateAction('finalize', { runDir, workDir: root })).ok, true);
  assert.deepEqual(readdirSync(runDir), ['gate-state.json']);
  await configAction('enable-reviewer', { reviewer: 'A' });
  await configAction('set-gate', { gate: { enabled: false } });
  assert.equal((await gateAction('check-config', { runDir })).should_skip, true);
});

test('check-config refreshes DSH model and effort from whole configs and keeps the locked reviewer and score', async (t) => {
  const f = repo(t);
  const home = join(f.root, 'reviewer home');
  const desktop = profilePatch(home);
  const shared = join(home, 'cordis.patch.yml');
  const policy = join(f.root, 'readonly.yml');
  writeFileSync(policy, '- id: fs-sandbox\n  disabled: false\n');
  const reviewer = { ...cli, adapter: 'dsh-headless', sync_profile: 'desktop', patch_file: policy, extra_env: { DSH_HOME: home } };
  await configAction('set-reviewer', { reviewer: 'audit', settings: reviewer });
  const check = async (model, effort) => {
    const result = await f.action('check-config');
    const expected = { id: 'audit', display_name: cli.display_name, adapter: reviewer.adapter, model, effort };
    assert.deepEqual(result.config_snapshot.reviewer, expected);
    assert.deepEqual(readGate(f.runDir).config_snapshot.reviewer, expected);
  };
  await check(null, null);
  writeFileSync(desktop, '- id: agent-default-model # desktop\n  config:\n    model: first\n    reasoningEffort: max\n');
  await check('first', 'max');
  f.write('tracked', 'change\n');
  const { snapshot_id } = await f.action('snapshot');
  const score = await f.action('record-score', { snapshotId: snapshot_id, assessment });
  writeFileSync(desktop, '- id: agent-default-model\n  config:\n    model: second\n');
  await check('second', null);
  writeFileSync(desktop, '- id: agent-default-model\n  config:\n    model: second\n    reasoningEffort: high\n');
  writeFileSync(shared, '- id: agent-default-model\n  config:\n    model: home\n');
  await check('home', null);
  writeFileSync(shared, '- id: agent-default-model\n  disabled: false\n');
  await check('second', 'high');
  writeFileSync(policy, '- id: agent-default-model\n  config:\n    model: pinned\n');
  await check('pinned', null);
  unlinkSync(desktop);
  await check(null, null);
  assert.equal(readGate(f.runDir).gate_locked, true);
  assert.deepEqual(readGate(f.runDir).assessment, score);
});

test('a shared multi-worktree ledger retains its batch through scoring, review and finalization', async (t) => {
  const f = repo(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: cli });
  const batchId = 'batch-A';
  const state = () => readGate(f.runDir);
  await f.action('check-config', { batchId: '  batch-A  ' });
  assert.equal(state().schema_version, 1);
  assert.equal(state().batch_id, batchId);

  const before = readFileSync(join(f.runDir, 'gate-state.json'), 'utf8');
  for (const action of ['check-config', 'capture-baseline', 'snapshot', 'assess', 'record-score', 'record-review', 'close-by-user', 'finalize']) {
    await assert.rejects(f.action(action, { batchId: 'batch-a' }), /BatchId conflict.*batch-A.*batch-a/);
  }
  assert.equal(readFileSync(join(f.runDir, 'gate-state.json'), 'utf8'), before);
  assert.deepEqual(readdirSync(f.runDir), ['gate-state.json']);

  await f.action('capture-baseline', { batchId });
  assert.equal(state().batch_id, batchId);
  f.write('tracked', 'integrated worktrees\n');
  const { snapshot_id, volume_metrics } = await f.action('snapshot', { multiWorktree: true });
  assert.equal(volume_metrics.multi_worktree, true);
  assert.equal(state().batch_id, batchId);
  await f.action('record-score', { batchId, snapshotId: snapshot_id, assessment });
  assert.equal(state().batch_id, batchId);
  assert.equal((await f.action('record-review', { snapshotId: snapshot_id, review: pass })).verdict, 'pass');
  assert.equal((await f.action('finalize', { batchId: '  ' })).final_status, 'passed');
  assert.equal(state().batch_id, batchId);
});

test('capture-baseline can open a batch ledger and finalize can bind an existing v1 ledger', async (t) => {
  const f = repo(t);
  await f.action('capture-baseline', { batchId: 'first' });
  assert.equal(readGate(f.runDir).batch_id, 'first');
  await f.action('check-config');
  assert.equal(readGate(f.runDir).batch_id, 'first');

  const legacy = join(f.root, 'legacy');
  const state = readGate(f.runDir);
  delete state.batch_id;
  mkdirSync(legacy);
  writeFileSync(join(legacy, 'gate-state.json'), JSON.stringify(state));
  assert.equal((await gateAction('finalize', { runDir: legacy, batchId: 'later' })).ok, true);
  assert.equal(readGate(legacy).batch_id, 'later');
});

test('snapshot replays the staged then unstaged baseline, includes committed, staged, new and binary edits, leaves real index unchanged', (t) => {
  const f = repo(t);
  f.write('tracked', 'original staged\n');
  f.git('add', 'tracked');
  f.write('tracked', 'baseline working\n');
  f.write('既有 空格.txt', 'private original');
  for (const [suffix, args] of [['head.txt', ['rev-parse', 'HEAD']], ['status.txt', ['status', '--porcelain']],
    ['diff.patch', ['diff']], ['cached.patch', ['diff', '--cached']]]) {
    writeFileSync(join(f.runDir, 'baseline.' + suffix), f.git(...args).replace(/\r?\n/g, '\r\n'));
  }
  f.write('committed', 'post-baseline commit\n');
  f.git('add', 'committed');
  f.git('commit', '-qm', 'after baseline');
  f.write('tracked', 'baseline working\nnew work\n');
  f.write('staged', 'staged only\n');
  f.git('add', 'staged');
  f.write('new.bin', Buffer.from([0, 255, 13, 10]));
  const before = f.git('diff', '--cached');
  const result = computeSnapshot(f.workDir, f.runDir);
  const patch = result.patch.toString();
  for (const s of ['+post-baseline commit', '+staged only', '+new work', 'GIT binary patch']) assert.ok(patch.includes(s), s);
  for (const s of ['+baseline working', 'private original', '+original staged']) assert.ok(!patch.includes(s), s);
  assert.equal(result.volume_metrics.files, 4);
  assert.equal(result.volume_metrics.additions, 3);
  assert.equal(result.volume_metrics.deletions, 0);
  assert.match(result.volume_metrics.attribution_warnings.join(), /既有 空格/);
  assert.equal(result.snapshot_id, createHash('sha256').update(result.patch).digest('hex'));
  assert.equal(f.git('diff', '--cached'), before);
  assert.equal(computeSnapshot(f.workDir, f.runDir).snapshot_id, result.snapshot_id);
  f.write('既有 空格.txt', 'different content');
  assert.notEqual(computeSnapshot(f.workDir, f.runDir).snapshot_id, result.snapshot_id);
});

test('RunDir nested in repo is excluded, file paths and retained attribution warnings are deterministic', (t) => {
  const f = repo(t);
  const nested = join(f.workDir, 'review artifacts');
  mkdirSync(nested);
  f.write('a [b].js', 'one\ntwo\n');
  const s = computeSnapshot(f.workDir, nested, true);
  assert.equal(s.volume_metrics.files, 1);
  assert.equal(s.volume_metrics.volume, 3);
  writeFileSync(join(nested, 'gate-state.json'), '{}');
  assert.equal(computeSnapshot(f.workDir, nested).snapshot_id, s.snapshot_id);
  writeFileSync(join(nested, 'baseline.cached.patch'), 'unreplayable\n');
  const warned = computeSnapshot(f.workDir, nested);
  assert.match(warned.volume_metrics.attribution_warnings.join(), /Incomplete.*Cannot reconstruct/);
  assert.match(warned.patch.toString(), /\+two/);
});

test('volume score boundaries apply to both axes', () => {
  for (const [lines, files, expected] of [[0,0,0],[20,2,0],[21,2,1],[0,3,1],[80,4,1],[81,4,2],[0,5,2],[250,10,2],[251,1,3],[1,11,3]]) {
    assert.equal(volumeScore(lines, files), expected);
  }
  assert.equal(volumeScore(0, 0, true), 3);
});

test('first-round capture preserves binary baseline bytes and names each preexisting untracked file', async (t) => {
  const f = repo(t);
  f.write('tracked', Buffer.from([0, 254, 1]));
  f.git('add', 'tracked');
  f.write('tracked', Buffer.from([0, 255, 2]));
  mkdirSync(join(f.workDir, 'new folder'));
  f.write('new folder/existing', 'private');
  assert.equal((await f.action('capture-baseline')).preserved, false);
  assert.equal(existsSync(join(f.runDir, 'gate-state.json')), false);
  f.write('new folder/later', 'this task\n');
  assert.equal((await f.action('capture-baseline')).preserved, true);
  const s = computeSnapshot(f.workDir, f.runDir);
  assert.match(s.patch.toString(), /\+this task/);
  assert.doesNotMatch(s.patch.toString(), /GIT binary patch|\+private/);
  assert.equal(s.volume_metrics.files, 1);
  assert.equal(s.volume_metrics.attribution_warnings.length, 1);
});

test('threshold, real high-risk path, uncertainty and version-bound low score', async (t) => {
  const f = repo(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: cli });
  await f.action('check-config');
  const s = await f.action('snapshot');
  const score = (a) => f.action('record-score', { assessment: { ...assessment, ...a }, snapshotId: s.snapshot_id });
  await assert.rejects(score({ scope: 4 }), /Invalid assessment/);
  await assert.rejects(score({ risk: 5 }), /Invalid assessment/);
  await assert.rejects(f.action('record-score', { assessment, snapshotId: 'stale' }), /stale/);
  assert.equal((await score({ scope: 1, risk: 1 })).decision, 'skip_low');
  assert.equal((await f.action('finalize')).ok, true);
  f.write('tracked', 'different\n');
  assert.equal((await f.action('finalize')).ok, false);
  assert.equal((await score({ scope: 3, risk: 2, confidence: 'low' })).decision, 'needs_user');
  assert.equal((await score({ scope: 1, risk: 3, high_risk_path_evidence: '' })).decision, 'needs_user');
  assert.equal((await score({ inconclusive: true })).decision, 'needs_user');
  const high = await score({ scope: 1, risk: 3, total_score: 10 });
  assert.equal(high.total_score, 4);
  assert.equal(high.decision, 'trigger');
  assert.equal(readGate(f.runDir).gate_locked, true);
});

test('conflicting stale assessment.snapshot_id is rejected even when -SnapshotId matches current snapshot', async (t) => {
  const f = repo(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: cli });
  await f.action('check-config');
  f.write('tracked', 'first\n');
  const s1 = await f.action('snapshot');
  f.write('tracked', 'second high-risk edit\n');
  const s2 = await f.action('snapshot');
  assert.notEqual(s1.snapshot_id, s2.snapshot_id);
  await assert.rejects(
    f.action('record-score', {
      snapshotId: s2.snapshot_id,
      assessment: { ...assessment, snapshot_id: s1.snapshot_id, scope: 0, risk: 0 },
    }),
    /stale snapshot/,
  );
  assert.equal((await f.action('finalize')).ok, false);
});

test('close-by-user with workDir binds current snapshot even before first snapshot, and record-score rejects finalized snapshots', async (t) => {
  const f = repo(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings: cli });
  await f.action('check-config');
  f.write('tracked', 'waived version\n');
  await f.action('close-by-user', { reason: 'Explicit waiver on current tree' });
  const closedState = readGate(f.runDir);
  assert.ok(closedState.snapshot_id);
  assert.equal((await f.action('finalize')).ok, true);
  await assert.rejects(
    f.action('record-score', { snapshotId: closedState.snapshot_id, assessment: { ...assessment, scope: 0, risk: 0 } }),
    /already finalized/,
  );
  f.write('tracked', 'edited after waiver\n');
  assert.equal((await f.action('finalize')).ok, false);
});

test('locked gate, two snapshot-bound review rounds, stale PASS invalidation and explicit waiver', async (t) => {
  const f = await ready(t);
  assert.equal(readGate(f.runDir).assessment.total_score, 6);
  assert.equal((await f.action('record-review', { snapshotId: f.snapshotId, review: change })).verdict, 'changes_requested');
  assert.equal((await f.action('finalize')).ok, false);
  f.write('tracked', 'fix\n');
  const s = await f.action('snapshot');
  await assert.rejects(f.action('record-review', { snapshotId: f.snapshotId, review: pass }), /snapshot/);
  assert.equal((await f.action('record-score', { assessment: { ...assessment, scope: 0, risk: 0 }, snapshotId: s.snapshot_id })).decision, 'trigger');
  await configAction('disable-reviewer', { reviewer: 'audit' });
  assert.equal((await f.action('check-config')).should_skip, false);
  assert.equal((await f.action('record-review', { snapshotId: s.snapshot_id, review: pass })).round, 2);
  assert.equal((await f.action('finalize')).final_status, 'passed');
  const path = join(f.runDir, 'gate-state.json');
  const state = readGate(f.runDir);
  state.third_party_reviews[1].findings = change.findings;
  writeFileSync(path, JSON.stringify(state));
  assert.equal((await f.action('finalize')).ok, false);
  state.third_party_reviews[1].findings = [];
  writeFileSync(path, JSON.stringify(state));
  assert.equal((await f.action('finalize', { workDir: null, snapshotId: s.snapshot_id })).ok, true);
  f.write('tracked', 'fix changed after PASS\n');
  assert.equal((await f.action('finalize')).ok, false);
  const last = await f.action('snapshot');
  await assert.rejects(f.action('record-review', { snapshotId: last.snapshot_id, review: pass }), /Two review rounds/);
  await assert.rejects(f.action('close-by-user', { reason: '  ' }));
  await f.action('close-by-user', { reason: 'User accepts remaining risk' });
  assert.equal((await f.action('finalize')).final_status, 'closed_by_user');
  assert.equal(readGate(f.runDir).third_party_reviews.length, 2);
  assert.equal(JSON.parse(readFileSync(join(f.runDir, 'third-party-review-1.json'))).snapshot_id, f.snapshotId);
});

test('without dispatch baseline a subsequent commit cannot hide behind an identical working diff', async (t) => {
  const f = await ready(t);
  await f.action('record-review', { snapshotId: f.snapshotId, review: pass });
  const prior = f.git('diff', 'HEAD');
  f.write('another.js', 'changed since review\n');
  f.git('add', 'another.js');
  f.git('commit', '-qm', 'second change');
  assert.equal(f.git('diff', 'HEAD'), prior);
  assert.equal((await f.action('finalize')).ok, false);
  const s = await f.action('snapshot');
  assert.notEqual(s.snapshot_id, f.snapshotId);
  assert.match(readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8'), /changed since review/);
});

test('already dirty embedded Git content remains bound to the snapshot and reviewer fingerprint', (t) => {
  const f = repo(t);
  mkdirSync(join(f.workDir, 'child'));
  f.git('-C', 'child', 'init', '-q');
  f.write('child/source', 'base\n');
  f.git('-C', 'child', 'add', 'source');
  f.git('-C', 'child', '-c', 'user.name=Test', '-c', 'user.email=test@invalid.local', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  f.git('-c', 'advice.addEmbeddedRepo=false', 'add', 'child');
  f.write('child/new', 'first');
  const s = computeSnapshot(f.workDir, f.runDir);
  assert.match(s.volume_metrics.attribution_warnings.join(), /nested Git worktree/);
  const before = workspaceFingerprint(f.workDir);
  f.write('child/new', 'other');
  assert.notEqual(workspaceFingerprint(f.workDir), before);
  assert.notEqual(computeSnapshot(f.workDir, f.runDir).snapshot_id, s.snapshot_id);
});
