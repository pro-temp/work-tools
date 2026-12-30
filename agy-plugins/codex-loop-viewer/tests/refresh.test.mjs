import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { zstdCompressSync } from 'node:zlib';
import { RunCatalog } from '../sidecars/viewer/catalog.mjs';
import { discoverRuns, readRawFile, readRunDetail } from '../sidecars/viewer/parser.mjs';

const conversation = '00000000-0000-4000-8000-000000000001';
const started = '2026-01-01T00:00:00.000Z';

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'viewer-refresh-'));
  const env = { TEMP: root, TMP: root, TMPDIR: root, CODEX_HOME: join(root, 'codex') };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    for (const [k, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const write = (dir, file, value) => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(join(dir, file), JSON.stringify(value));
  };
  const status = (dir, fields = {}) => write(dir, 'exec.status.json', {
    started_at: started, state: 'finished', task_kind: 'implement', run_dir: dir, ...fields,
  });
  const index = (seeds) => write(join(root, 'codex-loop'), 'runs.json', seeds);
  const gate = (dir, fields = {}) => write(dir, 'gate-state.json', {
    schema_version: 1, final_status: 'passed', third_party_reviews: [], ...fields,
  });
  const catalog = new RunCatalog(root, conversation, [join(root, 'workspace')]);
  return { root, status, index, gate, catalog };
}

function countReads(t) {
  const counts = { files: [], dirs: [], streams: [] };
  for (const [name, key] of [['readFileSync', 'files'], ['readdirSync', 'dirs'], ['createReadStream', 'streams']]) {
    const original = fs[name];
    t.mock.method(fs, name, (...args) => {
      const result = original(...args);
      counts[key].push(key === 'streams' ? result : args[0]);
      return result;
    });
  }
  syncBuiltinESMExports();
  return counts;
}

test('a full 200-run index stays warm and idle list checks skip historical directories', async (t) => {
  const { root, index, status, gate, catalog } = fixture(t);
  const seeds = Array.from({ length: 200 }, (_, i) => ({ run_dir: join(root, String(i)), title: 'run ' + i }));
  for (const { run_dir } of seeds) {
    status(run_dir);
    gate(run_dir);
  }
  index(seeds);
  const first = await catalog.list({ etag: '' });
  assert.equal(first.runs.length, 200);
  assert.ok(first.runs.every((r) => !('runDir' in r) && !('confirmedSessions' in r)));
  const reads = countReads(t);
  const { etag } = first;
  assert.deepEqual(await catalog.list({ etag, force: true }), { unchanged: true, etag });
  assert.equal(reads.files.length, 0);
  reads.dirs.length = 0;
  assert.deepEqual(await catalog.list({ etag }), { unchanged: true, etag });
  assert.equal(reads.dirs.length, 0);
  const fresh = join(root, 'new');
  status(fresh, { conversation_id: conversation });
  index([{ run_dir: fresh, title: 'fresh' }, ...seeds.slice(0, 199)]);
  const next = await catalog.list({ etag });
  assert.notEqual(next.etag, etag);
  assert.equal(next.runs[0].title, 'fresh');
  assert.equal(next.runs.length, 200);
  assert.ok(!next.runs.some((r) => r.title === 'run 199'));
  assert.ok(reads.dirs.every((dir) => dir === fresh));
  assert.equal((await catalog.getRun(next.defaultRunId)).runDir, fresh);
  assert.equal((await catalog.list({})).runs[0].runDir, fresh, 'old panels still receive the full list');
});

test('live summaries refresh without runs.json writes, including late shared gates and standalone review logs', async (t) => {
  const { root, index, status, gate, catalog } = fixture(t);
  const a = join(root, 'a');
  const b = join(root, 'b');
  const batch = join(root, 'shared');
  status(a, { state: 'running', runner_pid: process.pid, batch_id: 'joint' });
  status(b, { batch_id: 'joint' });
  index([{ run_dir: a }, { run_dir: b }]);
  const initial = await catalog.list({ etag: '' });
  assert.equal(initial.runs[0].effectiveState, 'running');
  const id = initial.defaultRunId;
  status(a, { batch_id: 'joint' });
  gate(batch, { batch_id: 'joint', final_status: 'pending_review', third_party_reviews: [
    { round: 1, reviewer: 'audit', findings: [], error_kind: 'awaiting_receipt' },
  ] });
  const active = await catalog.list({ etag: initial.etag });
  assert.ok(active.runs.every((r) => r.effectiveState === 'finished' && r.gate.review_in_progress));
  const run = await catalog.getRun(id);
  assert.equal(run.gateDir, batch);
  const before = await readRunDetail(run, '', run.gateDir);
  fs.writeFileSync(join(batch, 'third-party-review-1.log'), 'started');
  const after = await readRunDetail(run, before.etag, run.gateDir);
  assert.notEqual(after.etag, before.etag);
  gate(batch, { batch_id: 'joint' });
  const done = await catalog.list({ etag: active.etag });
  assert.ok(done.runs.every((r) => r.gate.final_status === 'passed'));
  gate(a, { batch_id: 'joint', final_status: 'blocked', snapshot_id: 'local' });
  const local = await catalog.list({ etag: done.etag, selectedRunId: id });
  assert.equal(local.runs.find((r) => r.id === id).gate.final_status, 'blocked');
  assert.equal(local.runs.find((r) => r.id !== id).gate.final_status, 'passed');
});

test('empty lists, context isolation and periodic discovery of unindexed scratch tasks', async (t) => {
  const { root, index, status, catalog } = fixture(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  index([]);
  const empty = await catalog.list({ etag: '' });
  assert.deepEqual(empty.runs, []);
  const dir = join(root, 'brain', conversation, 'scratch', 'legacy');
  status(dir, { work_dir: join(root, 'workspace') });
  assert.equal((await catalog.list({ etag: empty.etag })).unchanged, true);
  now += 46_000;
  const found = await catalog.list({ etag: empty.etag });
  assert.equal(found.runs[0].scope, 'conversation');
  const other = new RunCatalog(root, '', [join(root, 'workspace')]);
  const workspace = await other.list({ etag: found.etag });
  assert.equal(workspace.runs[0].scope, 'workspace');
  assert.equal((await catalog.getRun(found.defaultRunId)).scope, 'conversation');
  fs.unlinkSync(join(dir, 'exec.status.json'));
  const removed = await catalog.list({ etag: found.etag, force: true });
  assert.deepEqual(removed.runs, []);
  assert.equal(removed.defaultRunId, null);
});

function archive(t, compressed = false) {
  const { root, index } = fixture(t);
  const dir = join(process.env.CODEX_HOME, 'archived_sessions');
  fs.mkdirSync(dir, { recursive: true });
  const sid = '00000000-0000-4000-8000-000000000002';
  const path = join(dir, 'rollout-test-' + sid + '.jsonl' + (compressed ? '.zst' : ''));
  index([{ run_dir: join(root, 'gone'), session_id: sid }]);
  return { path, discover: () => discoverRuns(root).runs[0] };
}

const row = (type, payload, timestamp = started) => JSON.stringify({ type, timestamp, payload });
const message = (role, content) => row('response_item', { type: 'message', role, content });

test('stale hints share one lookup per root, with live sessions taking priority over archives', async (t) => {
  const { root, status, index, catalog } = fixture(t);
  const active = join(process.env.CODEX_HOME, 'sessions');
  const archiveDir = join(process.env.CODEX_HOME, 'archived_sessions');
  fs.mkdirSync(join(active, 'year'), { recursive: true });
  fs.mkdirSync(archiveDir, { recursive: true });
  const seeds = Array.from({ length: 6 }, (_, i) => {
    const sid = '00000000-0000-4000-8000-' + String(i).padStart(12, '0');
    const file = 'rollout-date-' + sid + '.jsonl';
    const runDir = join(root, 'indexed-' + i);
    fs.writeFileSync(join(archiveDir, file + '.zst'), zstdCompressSync(Buffer.from(message('user', 'archive'))));
    if (i === 0) fs.writeFileSync(join(active, 'year', file), message('user', 'active'));
    status(runDir, { session_id: sid, native_session: join(active, 'old', file) });
    return { run_dir: runDir, session_id: sid };
  });
  index(seeds);
  const reads = countReads(t);
  const runs = (await catalog.list({})).runs;
  assert.equal(runs.length, seeds.length);
  for (const run of runs) {
    const seed = seeds.find((s) => s.run_dir === run.runDir);
    assert.equal(run.sessionId, seed.session_id);
    assert.equal(run.nativeSession.endsWith('.zst'), seed !== seeds[0]);
    assert.ok(await catalog.hasSession(seed.session_id));
  }
  for (const dir of [active, join(active, 'year'), archiveDir]) {
    assert.equal(reads.dirs.filter((d) => d === dir).length, 1, dir);
  }
});

test('plain rollout polls consume just the tail, including split UTF-8 and a late tool result', async (t) => {
  const { path, discover } = archive(t);
  const lines = [
    row('event_msg', { type: 'task_started', turn_id: 'first' }),
    row('turn_context', { turn_id: 'first', model: 'initial', service_tier: 'fast' }),
    message('user', 'hello'.repeat(40000)),
    row('response_item', { type: 'function_call', call_id: 'pending', name: 'test' }),
  ];
  fs.writeFileSync(path, lines.join('\r\n') + '\r\n');
  const run = discover();
  const first = await readRunDetail(run);
  const reads = countReads(t);
  const bytes = Buffer.from(message('assistant', '你好'));
  const split = bytes.indexOf(Buffer.from('你')) + 1;
  fs.appendFileSync(path, bytes.subarray(0, split));
  const partial = await readRunDetail(run, first.etag);
  assert.equal(partial.turns[0].items.length, 1);
  fs.appendFileSync(path, bytes.subarray(split));
  const [a, b] = await Promise.all([readRunDetail(run), readRunDetail(run)]);
  assert.deepEqual(a, b);
  assert.equal(a.turns[0].items[1].text, '你好');
  assert.equal(reads.streams.length, 2, 'concurrent readers share a cursor');
  assert.ok(reads.streams.every((s) => s.bytesRead <= bytes.length + 128));
  fs.appendFileSync(path, '\n' + [
    row('response_item', { type: 'function_call_output', call_id: 'pending', output: 'done' }),
    row('turn_context', { turn_id: 'first', service_tier: null }),
    message('user', 'follow-up'),
    row('event_msg', { type: 'task_complete' }),
  ].join('\n'));
  const completed = await readRunDetail(run, a.etag);
  assert.equal(completed.turns.length, 1);
  const turn = completed.turns[0];
  assert.deepEqual(turn.items.map((it) => it.kind), ['tool_call', 'agent_message', 'user_message']);
  assert.equal(turn.items[0].outputText, 'done');
  assert.equal(turn.effective.model, 'initial');
  assert.equal(turn.effective.service_tier, null);
  assert.equal(turn.effectiveState, 'finished');
  assert.equal(first.turns[0].items[0].outputText, '');
  assert.equal(first.turns[0].effective.service_tier, 'fast');
  assert.equal((await readRunDetail(run, completed.etag)).unchanged, true);
  assert.equal(reads.streams.length, 3);
});

test('replaced, rewritten and truncated rollouts discard stale turns and still age to interrupted', async (t) => {
  const { path, discover } = archive(t);
  let now = Date.parse(started);
  t.mock.method(Date, 'now', () => now);
  fs.writeFileSync(path, message('user', 'before'));
  const run = discover();
  const first = await readRunDetail(run);
  assert.equal(first.run.effectiveState, 'running');
  now += 91_000;
  const idle = await readRunDetail(run, first.etag);
  assert.equal(idle.run.effectiveState, 'interrupted');
  for (const text of ['longer replacement'.repeat(200), 'tiny']) {
    fs.writeFileSync(path, message('user', text));
    const next = await readRunDetail(run);
    assert.deepEqual(next.turns.map((turn) => turn.promptText), [text]);
  }
  const replacement = path + '.new';
  fs.writeFileSync(replacement, message('user', 'final copy'));
  fs.renameSync(replacement, path);
  assert.equal((await readRunDetail(run)).turns[0].promptText, 'final copy');
});

test('compressed archives remain readable, cache by stamp and recover after an invalid stream', async (t) => {
  const { path, discover } = archive(t, true);
  fs.writeFileSync(path, 'invalid zstd input');
  const run = discover();
  assert.equal((await readRunDetail(run)).error, 'read-failed');
  const original = message('user', '归档') + '\n' + message('assistant', 'reply');
  fs.writeFileSync(path, zstdCompressSync(Buffer.from(original)));
  const reads = countReads(t);
  const first = await readRunDetail(run);
  assert.equal(first.turns[0].promptText, '归档');
  assert.equal(first.turns[0].items[0].text, 'reply');
  assert.equal((await readRunDetail(run, first.etag)).unchanged, true);
  assert.equal(reads.streams.length, 1);
  const raw = await readRawFile(run, first.turns[0].turnId, 'rollout');
  assert.equal(raw.content, original);
  assert.equal(raw.filename, basename(path));
});
