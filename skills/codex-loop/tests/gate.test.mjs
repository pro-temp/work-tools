import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { configAction } from '../scripts/lib/config.mjs';
import { gateAction, readGate } from '../scripts/lib/gate.mjs';
import { computeSnapshot, volumeScore, workspaceFingerprint } from '../scripts/lib/review-snapshot.mjs';
import { assessment, change, cli, pass, profilePatch, ready, repo, temporary } from './fixture.mjs';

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
  for (const action of ['check-config', 'capture-baseline', 'snapshot', 'record-score', 'record-review', 'close-by-user', 'finalize']) {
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
