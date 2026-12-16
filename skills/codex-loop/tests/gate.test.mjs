import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { configAction } from '../scripts/lib/config.mjs';
import { gateAction, readGate } from '../scripts/lib/gate.mjs';
import { computeSnapshot, volumeScore, workspaceFingerprint } from '../scripts/lib/review-snapshot.mjs';
import { git as runGit } from '../scripts/lib/worktree.mjs';
import { assessment, change, cli, jevResponse, mockJev, pass, profilePatch, ready, repo, temporary } from './fixture.mjs';

const javaTests = '**/src/test/**/*.java';
const staticDir = 'src/main/resources/static/';
function writePath(f, path, bytes) {
  mkdirSync(dirname(join(f.workDir, path)), { recursive: true });
  f.write(path, bytes);
}

test('Jev and subagents use the scored files and counts, with separate full snapshot and rule bindings', async t => {
  const f = await jevGate(t);
  const java = 'orders/src/test/订单 验收.java';
  writePath(f, java, 'excluded test source\n'.repeat(300));
  writePath(f, 'src/test/web.spec.js', 'frontend test\n');
  const initial = await f.action('snapshot');
  assert.deepEqual(initial.volume_metrics, { additions: 302, deletions: 1, lines: 303, files: 3,
    multi_worktree: false, volume: 3, attribution_warnings: [] });
  assert.ok(!('score_context_id' in initial));
  const fullPatch = readFileSync(join(f.runDir, 'final-diff.patch'));
  const fullStat = readFileSync(join(f.runDir, 'diff-stat.txt'));
  const setRules = async rules => {
    await configAction('set-gate', { gate: { score_exclude_globs: rules } });
    return f.action('check-config');
  };
  await setRules([javaTests]);
  const snap = await f.action('snapshot');
  const { score_context_id: context, snapshot_id: snapshotId, score_diff_file: file, excluded_from_scoring: excluded } = snap;
  assert.deepEqual(excluded, { files: 1, lines: 300, additions: 300, deletions: 0, paths: [java] });
  assert.deepEqual(snap.volume_metrics, { additions: 2, deletions: 1, lines: 3, files: 2, volume: 0, multi_worktree: false,
    attribution_warnings: [], raw: { files: 3, lines: 303, additions: 302, deletions: 1 }, excluded_from_scoring: excluded });
  assert.equal(snapshotId, initial.snapshot_id);
  assert.deepEqual(readFileSync(join(f.runDir, 'final-diff.patch')), fullPatch);
  assert.deepEqual(readFileSync(join(f.runDir, 'diff-stat.txt')), fullStat);
  const patch = readFileSync(file);
  const statFile = join(f.runDir, 'score-diff-stat.txt');
  const stat = readFileSync(statFile);
  assert.equal(readGate(f.runDir).score_diff_sha256, createHash('sha256').update(patch).digest('hex'));
  assert.match(patch.toString(), /frontend test/);
  assert.doesNotMatch(patch.toString(), /excluded test source/);
  const assess = () => f.assess({ snapshotId });
  const result = await assess();
  assert.deepEqual([result.score_diff_file, result.score_context_id, result.excluded_from_scoring], [file, context, excluded]);
  const payload = f.mock.requests.at(-1).body.state;
  assert.equal(payload.diff, patch.toString());
  assert.match(payload.diff_stat, /web\.spec\.js \| \+1 -0/);
  assert.match(payload.diff_stat, /tracked \| \+1 -1/);
  assert.match(stat.toString(), /web\.spec\.js\s+\|\s+1 \+/);
  assert.match(stat.toString(), /tracked\s+\|\s+2 \+-/);
  assert.match(stat.toString(), /[^\n]\n$/);
  assert.doesNotMatch(payload.diff_stat + stat.toString(), /\.java/);
  assert.deepEqual(payload.volume_metrics, { lines: 3, files: 2, volume: 0 });
  assert.deepEqual(payload.excluded_from_scoring, { files: 1, lines: 300, paths: [java] });
  const record = (extra = {}) => f.action('record-score', { snapshotId, assessment: { ...result.assessment, score_context_id: context }, ...extra });
  await record();
  writeFileSync(file, fullPatch);
  await assert.rejects(record(), /score-diff.patch/);
  await assert.rejects(assess(), /score-diff.patch/);
  unlinkSync(file);
  await assert.rejects(record(), /score-diff.patch/);
  await f.action('snapshot');
  await setRules([javaTests, javaTests]);
  assert.equal(readGate(f.runDir).score_context_id, context);
  await setRules(['**/*_test.go']);
  const invalidated = readGate(f.runDir);
  for (const key of ['snapshot_id', 'assessment', 'volume_metrics', 'score_diff_sha256', 'score_context_id']) assert.ok(invalidated[key] == null);
  await assert.rejects(assess(), /stale snapshot/);
  assert.ok(!(await f.action('finalize')).ok);
  const noHits = await f.action('snapshot');
  assert.equal(noHits.snapshot_id, snapshotId);
  assert.notEqual(noHits.score_context_id, context);
  assert.equal(noHits.score_diff_file, join(f.runDir, 'final-diff.patch'));
  assert.equal(noHits.excluded_from_scoring.files, 0);
  assert.ok(!existsSync(file) && !existsSync(statFile));
  await assert.rejects(record(), /score_context_id/);
  await assert.rejects(record({ scoreContextId: noHits.score_context_id }), /score_context_id/);
  await assert.rejects(record({ assessment }), /score_context_id/);
  await assess();
  assert.ok(!('excluded_from_scoring' in f.mock.requests.at(-1).body.state));
  await configAction('set-gate', { gate: { assessor_provider: 'subagent' } });
  await f.action('check-config');
  const fallback = await assess();
  assert.deepEqual([fallback.next_action, fallback.score_context_id, fallback.score_diff_file],
    ['run_subagent', noHits.score_context_id, noHits.score_diff_file]);
  await setRules([]);
  await f.action('snapshot');
  await assert.rejects(record(), /score_context_id/);
  assert.equal((await record({ assessment })).decision, 'trigger');
});

test('the rule scorer skips matching text and binaries, distinguishes empty diffs and respects both zero cutoffs', async t => {
  const rules = [javaTests, staticDir + '**'];
  const f = await jevGate(t, { score_exclude_globs: rules });
  f.write('tracked', 'start\n');
  const empty = await f.action('snapshot');
  assert.equal(empty.volume_metrics.raw.files, 0);
  assert.equal((await f.assess({ snapshotId: empty.snapshot_id })).assessment.assessor.provider, 'typesafe');
  writePath(f, 'src/test/java/Case.java', 'test A\n');
  const font = staticDir + 'ui.woff';
  writePath(f, font, Buffer.from([0, 1, 2]));
  const snap = await f.action('snapshot');
  assert.deepEqual(snap.volume_metrics.raw, { files: 2, additions: 1, deletions: 0, lines: 1 });
  assert.deepEqual(snap.excluded_from_scoring, { ...snap.volume_metrics.raw, paths: [font, 'src/test/java/Case.java'] });
  assert.equal(readFileSync(snap.score_diff_file).length, 0);
  assert.equal(readFileSync(join(f.runDir, 'score-diff-stat.txt')).length, 0);
  const snapshotId = snap.snapshot_id;
  const low = await f.assess({ snapshotId, batchId: 'batch' });
  assert.deepEqual([low.assessed, low.next_action, low.assessment.scope, low.assessment.risk], [true, 'finalize', 0, 0]);
  assert.deepEqual(low.assessment.assessor, { provider: 'rule', model: null, latency_ms: 0, fallback_reason: null });
  assert.match(low.assessment.rationale, /所有变更均命中评分与正式独审的排除规则/);
  assert.deepEqual(low.assessment.watch_points, ['终检仍校验完整快照']);
  assert.equal(readGate(f.runDir).batch_id, 'batch');
  assert.equal((await f.action('finalize')).ok, true);
  f.write('src/test/java/Case.java', 'changed after scoring\n');
  assert.equal((await f.action('finalize')).ok, false);
  f.write('src/test/java/Case.java', 'test A\n');
  f.write(font, Buffer.from([0, 1, 3]));
  assert.equal((await f.action('finalize')).ok, false);
  f.write(font, Buffer.from([0, 1, 2]));
  for (const [runDir, gate] of [[f.runDir, { threshold: 0 }], [join(f.root, 'floor'), { threshold: 6, high_risk_floor: 0 }]]) {
    await configAction('set-gate', { gate });
    await f.action('check-config', { runDir });
    await f.action('snapshot', { runDir });
    const high = await f.assess({ runDir, snapshotId });
    assert.deepEqual([high.next_action, high.assessment.decision], ['run_review', 'trigger']);
  }
  await configAction('set-gate', { gate: { score_exclude_globs: [] } });
  assert.deepEqual((await f.action('check-config')).config_snapshot.risk_gate.score_exclude_globs, rules);
  assert.equal((await f.action('snapshot')).score_context_id, snap.score_context_id);
  assert.equal((await f.assess({ snapshotId })).next_action, 'already_locked');
  assert.equal(f.mock.requests.length, 1);
});

test('multi-worktree and attribution warnings bypass the rule scorer even if every file matches', async t => {
  const f = await jevGate(t, { score_exclude_globs: [javaTests] });
  f.write('tracked', 'start\n');
  writePath(f, 'src/test/A.java', 'a\n');
  const single = await f.action('snapshot');
  const multi = await f.action('snapshot', { multiWorktree: true });
  assert.notEqual(multi.score_context_id, single.score_context_id);
  assert.equal(multi.volume_metrics.volume, 3);
  assert.equal((await f.assess({ snapshotId: multi.snapshot_id })).assessment.assessor.provider, 'typesafe');
  await configAction('set-gate', { gate: { score_exclude_globs: ['**/*Test.java', javaTests] } });
  await f.action('check-config');
  assert.equal((await f.action('snapshot')).volume_metrics.volume, 3);
  const runDir = join(f.root, 'attribution');
  await f.action('capture-baseline', { runDir });
  await f.action('check-config', { runDir });
  writePath(f, 'src/test/B.java', 'b\n');
  const warned = await f.action('snapshot', { runDir });
  assert.equal(warned.volume_metrics.raw.files, warned.excluded_from_scoring.files);
  assert.equal(warned.volume_metrics.multi_worktree, false);
  const warnings = '\n' + warned.attribution_warnings.join('\n');
  assert.match(warnings, /Existing untracked path "src\/test\/A.java"/);
  assert.equal(readFileSync(join(runDir, 'score-diff-stat.txt'), 'utf8'), warnings);
  assert.ok(readFileSync(join(runDir, 'diff-stat.txt'), 'utf8').endsWith(warnings));
  const res = await f.assess({ runDir, snapshotId: warned.snapshot_id });
  assert.deepEqual([res.next_action, res.fallback_reason, res.score_context_id], ['run_subagent', 'attribution_warnings', warned.score_context_id]);
  assert.equal(f.mock.requests.length, 1);
});

test('both trees drop matching regular files but retain links, type changes, gitlinks and the production side of a move', async t => {
  const f = repo(t);
  // This is Git's supported symlink checkout on systems without symlink privileges.
  f.git('config', 'core.symlinks', 'false');
  const dir = 'src/test/';
  writePath(f, dir + 'link.java', '../first');
  writePath(f, dir + 'type.java', '../target');
  writePath(f, dir + 'modified.java', 'old\n');
  writePath(f, 'src/main/Moved.java', 'production\n');
  f.git('add', '.');
  for (const file of ['link.java', 'type.java']) {
    const oid = f.git('hash-object', '-w', dir + file).trim();
    f.git('update-index', '--cacheinfo', '120000', oid, dir + file);
  }
  const removed = 'src/test/gone\t空 格.java';
  const blob = f.git('rev-parse', ':src/test/modified.java').trim();
  // Represent a POSIX commit in the index without checking its tab name out on NTFS.
  f.git('config', 'core.protectNTFS', 'false');
  f.git('update-index', '--add', '--cacheinfo', '100755', blob, removed);
  const opaque = Buffer.from('100644 ' + blob + '\tsrc/test/opaque\xff.java\0', 'latin1');
  runGit(['update-index', '-z', '--index-info'], f.workDir, { input: opaque });
  f.git('commit', '-qm', 'base with links, executable and source');
  f.git('rm', '--cached', dir + 'type.java');
  f.write(dir + 'type.java', 'plain text now\n');
  f.write(dir + 'link.java', '../second');
  f.write(dir + 'modified.java', 'new\n');
  f.git('mv', 'src/main/Moved.java', dir + 'Moved.java');
  f.write(dir + 'binary.java', Buffer.from([0, 1, 255]));
  f.git('init', '-q', dir + 'nested.java');
  f.git('-C', dir + 'nested.java', '-c', 'user.name=Test', '-c', 'user.email=test@invalid.local', '-c', 'commit.gpgsign=false',
    'commit', '-qm', 'nested', '--allow-empty');
  await configAction('set-reviewer', { reviewer: 'audit', settings: cli });
  await configAction('set-gate', { gate: { score_exclude_globs: [javaTests] } });
  await f.action('check-config');
  const before = readFileSync(join(f.workDir, '.git/index'));
  const s = await f.action('snapshot');
  assert.deepEqual(readFileSync(join(f.workDir, '.git/index')), before);
  assert.deepEqual(s.excluded_from_scoring, { files: 5, lines: 5, additions: 2, deletions: 3,
    paths: [dir + 'Moved.java', dir + 'binary.java', removed, dir + 'modified.java', '"src/test/opaque\\377.java"'] });
  assert.equal(s.volume_metrics.files, 4);
  const patch = readFileSync(s.score_diff_file, 'utf8');
  assert.match(patch, /a\/src\/main\/Moved.java b\/src\/main\/Moved.java\ndeleted file mode/);
  assert.match(readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8'), /GIT binary patch/);
  assert.doesNotMatch(patch, /GIT binary patch|binary\.java/);
  assert.match(patch, /\+\.\.\/second/);
  assert.match(patch, /\+plain text now/);
  assert.match(patch, /\+Subproject commit/);
  assert.doesNotMatch(patch, /b\/src\/test\/(?:modified|Moved).java/);
});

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
  const assessWith = response => {
    mock.reply = (_req, res) => res.end(JSON.stringify(response));
    return assess();
  };
  return { ...f, mock, assess, assessWith, snapshotId: snapshot_id };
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

test('both Jev context modes send the complete large diff and the serialized body limit is inclusive', async t => {
  const f = await jevGate(t);
  f.write('tracked', '验'.repeat(118_500) + '\n');
  const { snapshot_id: snapshotId } = await f.action('snapshot');
  const patch = readFileSync(join(f.runDir, 'final-diff.patch'), 'utf8');
  for (const longContext of [false, true]) {
    await configAction('set-gate', { gate: { jev_long_context: longContext } });
    await f.action('check-config');
    assert.equal((await f.assess({ snapshotId })).next_action, 'finalize');
    const { body, headers } = f.mock.requests.at(-1);
    assert.equal(body.state.diff, patch);
    assert.equal(headers['typesafe-danger-zone-long-context'], longContext ? 'true' : undefined);
  }
  const { body } = f.mock.requests.at(-1);
  const remaining = 32 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(body));
  const task = body.state.task + 'x'.repeat(remaining);
  assert.equal((await f.assess({ snapshotId, task })).next_action, 'finalize');
  const before = readGate(f.runDir);
  assert.equal((await f.assess({ snapshotId, task: task + 'x' })).fallback_reason, 'context_budget_exceeded');
  assert.deepEqual(readGate(f.runDir), before);
  assert.equal(f.mock.requests.length, 3);
});

test('added, changed and removed build binaries count only as files and never reach Jev', async t => {
  const f = await jevGate(t, { score_exclude_globs: [staticDir + '**'] });
  const font = staticDir + 'font.woff';
  const old = staticDir + 'old.ttf';
  const icon = staticDir + 'icon.ico';
  writePath(f, font, Buffer.from([0, 1]));
  writePath(f, old, Buffer.from([0, 2]));
  f.git('add', staticDir);
  await f.action('capture-baseline');
  f.write(font, Buffer.from([0, 3]));
  f.write(icon, Buffer.from([0, 4]));
  unlinkSync(join(f.workDir, old));
  f.write('tracked', 'production change\n');
  const snap = await f.action('snapshot');
  const full = computeSnapshot(f.workDir, f.runDir);
  assert.equal(snap.snapshot_id, full.snapshot_id);
  assert.deepEqual(readFileSync(join(f.runDir, 'final-diff.patch')), full.patch);
  assert.equal(readFileSync(join(f.runDir, 'diff-stat.txt'), 'utf8'), full.stat);
  assert.equal(full.patch.toString().match(/GIT binary patch/g).length, 3);
  assert.deepEqual(snap.volume_metrics.raw, { files: 4, additions: 1, deletions: 1, lines: 2 });
  assert.deepEqual(snap.excluded_from_scoring, { files: 3, additions: 0, deletions: 0, lines: 0, paths: [font, icon, old] });
  assert.doesNotMatch(readFileSync(join(f.runDir, 'score-diff-stat.txt'), 'utf8'), /static|Bin/);
  const result = await f.assess({ snapshotId: snap.snapshot_id });
  assert.equal(result.assessment.assessor.provider, 'typesafe');
  const { state } = f.mock.requests[0].body;
  assert.deepEqual(state.volume_metrics, { files: 1, lines: 2, volume: 0 });
  assert.deepEqual(state.excluded_from_scoring, { files: 3, lines: 0, paths: [font, icon, old] });
  assert.equal(state.diff, readFileSync(snap.score_diff_file, 'utf8'));
  assert.match(state.diff, /\+production change/);
  assert.doesNotMatch(state.diff + state.diff_stat, /static|GIT binary patch|二进制文件内容已省略/);
});

test('Jev strips Git binary bodies, preserves adjacent text diffs, and defers opaque binaries', async t => {
  const f = await jevGate(t, { jev_long_context: true });
  f.write('asset.png', Buffer.from([0, 1, 0, 255]));
  const snap = await f.action('snapshot');
  assert.equal((await f.assess({ snapshotId: snap.snapshot_id })).assessed, true);
  const { diff } = f.mock.requests[0].body.state;
  assert.match(diff, /asset\.png/);
  assert.match(diff, /二进制文件内容已省略/);
  assert.match(diff, /\+new line/);
  assert.doesNotMatch(diff, /literal \d|GIT binary patch/);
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
  const tokenError = '{"detail":{"error_type":"max_tokens_exceeded"}}';
  for (const [code, body, reason] of [
    [400, tokenError, 'context_budget_exceeded'],
    [400, '{"detail":{"error_type":"invalid_request","message":"max_tokens_exceeded"}}', 'http_error'],
    [400, '{"detail":"max_tokens_exceeded"}', 'http_error'], [400, 'null', 'http_error'], [400, '<html>', 'http_error'],
    [401, '', 'auth_error'], [403, '', 'auth_error'], [429, '', 'rate_limited'], [500, tokenError, 'http_error'],
  ]) {
    f.mock.reply = (_req, res) => { res.writeHead(code); res.end(body); };
    await check(reason);
  }
  f.mock.reply = req => req.socket.destroy();
  await check('network_error');
  f.mock.reply = () => {};
  await check('timeout');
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

test('Jev accepts the rounding bound for each choice count and still requires a maximizing choice', async t => {
  const f = await jevGate(t);
  for (const [field, probabilities, valid] of [
    ['scope', [0.68, 0.1, 0.1, 0.1], true], ['scope', [0.72, 0.1, 0.1, 0.1], true],
    ['scope', [0.67, 0.1, 0.1, 0.1], false], ['scope', [0.73, 0.1, 0.1, 0.1], false],
    ['risk', [0.575, 0.1, 0.1, 0.1, 0.1], true], ['risk', [0.625, 0.1, 0.1, 0.1, 0.1], true],
    ['risk', [0.57, 0.1, 0.1, 0.1, 0.1], false], ['risk', [0.63, 0.1, 0.1, 0.1, 0.1], false],
    ['scope', [0.4999996, 0.5000004, 0, 0], true], ['scope', [0.499999, 0.500001, 0, 0], false],
  ]) {
    const response = jevResponse();
    response.answers[field].probabilities = { ...probabilities };
    const result = await f.assessWith(response);
    if (valid) assert.equal(result.assessment.decision, 'skip_low', String(probabilities));
    else assert.equal(result.fallback_reason, 'invalid_response', String(probabilities));
  }
});

test('low confidence Jev scores respect hard fallbacks and commit the matching ledger status and action', async t => {
  const f = await jevGate(t, { threshold: 4, high_risk_floor: 2 });
  const low = (scope, risk) => {
    const response = jevResponse(scope, risk);
    response.answers.scope.confidence = 0.549;
    return response;
  };
  const below = low(1, 1);
  below.answers.risk.probabilities = { 0: 0.2, 1: 0.451, 2: 0.03, 3: 0.281, 4: 0.038 };
  const skipped = await f.assessWith(below);
  const ledger = readGate(f.runDir);
  assert.deepEqual(ledger.assessment, skipped.assessment);
  assert.deepEqual([skipped.assessment.confidence, skipped.assessment.decision, ledger.final_status, skipped.next_action],
    ['low', 'skip_low', 'skipped_low', 'finalize']);
  assert.equal((await f.action('finalize')).ok, true);

  const defer = async (response, reason) => {
    assert.deepEqual(await f.assessWith(response), { ok: true, assessed: false, next_action: 'run_subagent',
      snapshot_id: f.snapshotId, fallback_reason: reason });
    assert.deepEqual(readGate(f.runDir), ledger);
  };
  const near = low(2, 1);
  await defer(near, 'low_confidence_borderline');
  // The three high-risk buckets total 0.35, represented in JS as 0.3499999999999999.
  near.answers.risk.probabilities = { 0: 0.2, 1: 0.45, 2: 0.03, 3: 0.282, 4: 0.038 };
  await defer(near, 'high_risk_probability_mass');
  near.answers.needs_caller_context.noul = 0.6;
  await defer(near, 'needs_caller_context');
  await defer(low(1, 2), 'needs_high_risk_path_evidence');

  const manual = await f.action('record-score', { snapshotId: f.snapshotId, jevPolicy: true,
    assessment: { ...assessment, scope: 3, risk: 1, confidence: 'low', assessor: { provider: 'typesafe' } } });
  assert.equal(manual.decision, 'needs_user');
  assert.equal(readGate(f.runDir).final_status, 'needs_user');

  const triggered = await f.assessWith(low(3, 1));
  const locked = readGate(f.runDir);
  assert.deepEqual(locked.assessment, triggered.assessment);
  assert.deepEqual([triggered.assessment.confidence, triggered.assessment.decision, locked.final_status, triggered.next_action],
    ['low', 'trigger', 'pending_review', 'run_review']);
  assert.equal(locked.gate_locked, true);
});

test('Jev recovers from two pre-handshake disconnects with one request body and deadline', async t => {
  const f = await jevGate(t);
  let disconnect = socket => socket.destroy();
  const peer = createServer(socket => socket.once('data', () => disconnect(socket)));
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => peer.close(resolve)));
  const tlsEndpoint = 'https://127.0.0.1:' + peer.address().port;
  const nativeFetch = globalThis.fetch;
  let attemptMs;
  const fetchFromPeer = async (_url, request) => {
    const start = performance.now();
    try { return await nativeFetch(tlsEndpoint, request); }
    finally { attemptMs = performance.now() - start; }
  };
  const attempts = t.mock.method(globalThis, 'fetch');
  attempts.mock.mockImplementationOnce(fetchFromPeer);
  attempts.mock.mockImplementationOnce(fetchFromPeer, 1);
  const recovered = await f.assess();
  assert.equal(recovered.next_action, 'finalize');
  assert.ok(recovered.assessment.assessor.latency_ms >= Math.floor(attemptMs));
  assert.equal(attempts.mock.callCount(), 3);
  const [first, second, third] = attempts.mock.calls;
  const beforeHandshake = /disconnected before secure TLS connection was established/i;
  for (const failed of [first, second]) {
    await assert.rejects(failed.result, ({ cause }) => cause.code === 'ECONNRESET' && beforeHandshake.test(cause.message));
    assert.equal(failed.arguments[0], third.arguments[0]);
    assert.equal(failed.arguments[1].signal, third.arguments[1].signal);
    assert.equal(failed.arguments[1].headers, third.arguments[1].headers);
  }
  assert.equal(f.mock.requests.length, 1);
  const [{ body, headers }] = f.mock.requests;
  assert.equal(body.state.snapshot_id, f.snapshotId);
  assert.equal(Number(headers['content-length']), Buffer.byteLength(JSON.stringify(body)));

  attempts.mock.resetCalls();
  attempts.mock.mockImplementation(fetchFromPeer);
  assert.equal((await f.assess()).fallback_reason, 'network_error');
  assert.equal(attempts.mock.callCount(), 3);

  attempts.mock.resetCalls();
  disconnect = socket => socket.resetAndDestroy();
  assert.equal((await f.assess()).fallback_reason, 'network_error');
  assert.equal(attempts.mock.callCount(), 1);
  await assert.rejects(attempts.mock.calls[0].result, ({ cause }) => cause.code === 'ECONNRESET' && !beforeHandshake.test(cause.message));
});

test('the assess CLI exits on its shared deadline while the retry is still awaiting TLS', async t => {
  let handshakes = 0;
  let peerTimedOut = false;
  const peer = createServer(socket => socket.once('data', () => {
    if (++handshakes === 1) return socket.end();
    socket.once('error', error => assert.equal(error.code, 'ECONNRESET')); // Closing the CLI can reset this socket on Windows.
    socket.setTimeout(5000, () => { peerTimedOut = true; socket.end(); });
  }));
  await new Promise(resolve => peer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => peer.close(resolve)));
  const f = await jevGate(t, { jev_endpoint: 'https://127.0.0.1:' + peer.address().port, jev_timeout_sec: 1 });
  const ledger = readGate(f.runDir);
  const script = fileURLToPath(new URL('../scripts/gate-codex-loop.ps1', import.meta.url));
  const { stdout } = await promisify(execFile)('pwsh', ['-NoProfile', '-NonInteractive', '-File', script,
    '-Action', 'assess', '-RunDir', f.runDir, '-SnapshotId', f.snapshotId, '-Task', 'Check the change'], { windowsHide: true });
  assert.deepEqual(JSON.parse(stdout), { ok: true, assessed: false, next_action: 'run_subagent',
    snapshot_id: f.snapshotId, fallback_reason: 'timeout' });
  assert.equal(handshakes, 2);
  assert.equal(peerTimedOut, false, 'PowerShell waited for the peer to close the abandoned handshake');
  assert.deepEqual(readGate(f.runDir), ledger);
});

test('a disconnect after Jev response headers does not resend the request', async t => {
  const f = await jevGate(t);
  let partial;
  const nativeFetch = globalThis.fetch;
  const attempts = t.mock.method(globalThis, 'fetch', async (...args) => {
    const response = await nativeFetch(...args);
    partial.destroy();
    return response;
  });
  for (const [status, reason] of [[200, 'network_error'], [400, 'http_error'], [421, 'http_error']]) {
    const previousRequests = f.mock.requests.length;
    attempts.mock.resetCalls();
    f.mock.reply = (_req, res) => { partial = res; res.writeHead(status); res.write('{'); };
    assert.equal((await f.assess()).fallback_reason, reason);
    assert.equal(attempts.mock.callCount(), 1);
    assert.equal(f.mock.requests.length, previousRequests + 1);
    assert.equal((await attempts.mock.calls[0].result).bodyUsed, true);
  }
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
