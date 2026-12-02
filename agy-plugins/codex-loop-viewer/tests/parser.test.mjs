import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { discoverRuns, readRawFile, readRunDetail } from '../sidecars/viewer/parser.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'viewer gate '));
  const env = { TEMP: root, TMP: root, TMPDIR: root, CODEX_HOME: join(root, 'codex'), CODEX_LOOP_CONFIG: join(root, 'config.json') };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [k, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[k];
      else process.env[k] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const run = join(root, 'run');
  mkdirSync(run);
  mkdirSync(join(root, 'codex-loop'));
  writeFileSync(join(root, 'codex-loop', 'runs.json'), JSON.stringify([{ run_dir: run }]));
  const write = (file, value) => writeFileSync(join(run, file), JSON.stringify(value));
  write('exec.status.json', { task_kind: 'implement', state: 'finished', started_at: '2026-01-01T00:00:00Z', work_dir: root });
  const discover = () => discoverRuns(root).runs[0];
  return { root, run, write, discover };
}

test('legacy run, missing gate and missing review_responses still render from the original handoff', async (t) => {
  const f = fixture(t);
  f.write('exec.handoff.json', { status: 'done', summary: 'legacy' });
  const entry = f.discover();
  assert.equal(entry.gate, null);
  const detail = await readRunDetail(entry);
  assert.equal(detail.run.gate, null);
  assert.equal(detail.turns[0].handoff.summary, 'legacy');
  assert.equal((await readRunDetail(entry, detail.etag)).unchanged, true);
  assert.equal((await readRawFile(entry, '', 'gate')).error, 'file-not-found');
});

test('list and detail refresh for ledger and standalone review files; summaries allowlist fields and Raw is scoped', async (t) => {
  const f = fixture(t);
  const responses = [{ id: 'R1', stance: 'partial', applied: true, rationale: 'verified', evidence: 'caller:2', codex_proposal: 'keep one check' }];
  f.write('exec.handoff.json', { status: 'done', review_responses: responses });
  const entry = f.discover();
  const first = await readRunDetail(entry);
  const review = { round: 1, reviewer: 'audit', display_name: 'DSH 审查', model: 'workbuddy/deepseek-v4.1-flash', effort: 'max',
    snapshot_id: 'abc', verdict: 'changes_requested', summary: 'revise', raw_output: 'VERDICT: CHANGES_REQUESTED\n- [BLOCKING] defect',
    thinking: 'checked caller', usage: { input_tokens: 100, output_tokens: 40 },
    findings: [{ severity: 'blocking', issue: 'defect', evidence: 'f:2', suggestion: 'fix', internal: 'hidden-value' }] };
  const state = { schema_version: 1, snapshot_id: 'abc',
    config_snapshot: { reviewer: { id: 'audit', display_name: 'DSH 审查', adapter: 'dsh-headless', model: 'workbuddy/deepseek-v4.1-flash', effort: 'max' }, extra_env: { TOKEN: 'hidden-value' } },
    gate_locked: true, final_status: 'blocked', final_reason: 'revise', volume_metrics: { volume: 2 }, assessment: { total_score: 6, scope: 1, risk: 3 },
    third_party_reviews: [review] };
  f.write('gate-state.json', state);
  const list = f.discover();
  assert.equal(list.gate.final_status, 'blocked');
  assert.equal(list.gate.reviewer.model, 'workbuddy/deepseek-v4.1-flash');
  assert.equal(list.gate.reviewer.effort, 'max');
  assert.ok(!JSON.stringify(list.gate).includes('hidden-value'));
  const second = await readRunDetail(entry, first.etag);
  assert.equal(second.unchanged, false);
  assert.equal(second.run.gate.total_score, 6);
  assert.equal(second.run.gate.third_party_reviews[0].model, 'workbuddy/deepseek-v4.1-flash');
  assert.equal(second.run.gate.third_party_reviews[0].effort, 'max');
  assert.equal(second.run.gate.third_party_reviews[0].raw_output, 'VERDICT: CHANGES_REQUESTED\n- [BLOCKING] defect');
  assert.equal(second.run.gate.third_party_reviews[0].thinking, 'checked caller');
  assert.equal(second.run.gate.third_party_reviews[0].findings[0].evidence, 'f:2');
  assert.deepEqual(second.turns[0].handoff.review_responses, responses);
  assert.ok(!JSON.stringify(second.run.gate).includes('hidden-value'));
  f.write('third-party-review-1.json', review);
  writeFileSync(join(f.run, 'third-party-review-1.log'), 'exit=0\n--- stdout ---\nVERDICT: CHANGES_REQUESTED\n');
  const third = await readRunDetail(entry, second.etag);
  assert.equal(third.unchanged, false);
  assert.notEqual(f.discover().gateSignature, list.gateSignature);
  assert.equal(third.run.gate.third_party_reviews[0].rawFile, 'third-party-review-1.json');
  assert.equal(third.run.gate.third_party_reviews[0].logFile, 'third-party-review-1.log');
  const raw = await readRawFile(entry, 'third-party-review-1.json', 'third_party_review');
  assert.deepEqual(JSON.parse(raw.content), review);
  const rawLog = await readRawFile(entry, 'third-party-review-1.log', 'third_party_log');
  assert.match(rawLog.content, /exit=0/);
  f.write('third-party-review-1.json', { ...review, summary: 'an updated raw finding' });
  const fourth = await readRunDetail(entry, third.etag);
  assert.notEqual(fourth.etag, third.etag);
  state.final_status = 'closed_by_user';
  f.write('gate-state.json', state);
  assert.equal((await readRunDetail(entry, fourth.etag)).run.gate.final_status, 'closed_by_user');
  assert.equal(JSON.parse((await readRawFile(entry, 'gate-state.json', 'gate')).content).snapshot_id, 'abc');
  for (const name of ['../gate-state.json', 'gate-state.json', 'third-party-review-1.log', '..\\third-party-review-1.json', 'config.json']) {
    assert.equal((await readRawFile(entry, name, 'third_party_review')).error, 'file-not-found');
  }
  for (const name of ['../third-party-review-1.log', 'third-party-review-1.json', 'gate-state.json', 'config.json']) {
    assert.equal((await readRawFile(entry, name, 'third_party_log')).error, 'file-not-found');
  }
});

test('a pruned status with an archived rollout keeps remaining gate artifacts in the refresh and Raw paths', async (t) => {
  const f = fixture(t);
  const sid = '00000000-0000-4000-8000-000000000001';
  const sessions = join(process.env.CODEX_HOME, 'archived_sessions');
  mkdirSync(sessions, { recursive: true });
  const rollout = join(sessions, 'rollout-archive-' + sid + '.jsonl');
  writeFileSync(rollout, JSON.stringify({ type: 'event_msg', timestamp: '2026-01-01T00:00:00Z', payload: { type: 'task_started', turn_id: 'one' } }) + '\n');
  rmSync(join(f.run, 'exec.status.json'));
  writeFileSync(join(f.root, 'codex-loop', 'runs.json'), JSON.stringify([{ run_dir: f.run, session_id: sid, native_session: rollout }]));
  const entry = f.discover();
  assert.equal(entry.rolloutOnly, true);
  const legacy = await readRunDetail(entry);
  assert.equal(legacy.run.gate, null);
  f.write('gate-state.json', { schema_version: 1, third_party_reviews: [], final_status: 'skipped_unconfigured', gate_locked: false });
  const updated = await readRunDetail(entry, legacy.etag);
  assert.equal(updated.run.gate.final_status, 'skipped_unconfigured');
  assert.equal(f.discover().gate.final_status, 'skipped_unconfigured');
  assert.equal((await readRawFile(entry, '', 'gate')).filename, 'gate-state.json');
});

test('timed-out DSH NDJSON raw_output is decoded into readable thinking/usage without JSON-line gibberish', async (t) => {
  const f = fixture(t);
  f.write('exec.handoff.json', { status: 'done', summary: 'ok' });
  const ndjson = [
    JSON.stringify({ type: 'session', sessionId: 's1' }),
    JSON.stringify({ type: 'thinking', text: 'Line 1\n\nLine 2' }),
    JSON.stringify({ type: 'status', phase: 'step_end', usage: { inputTokens: 50, outputTokens: 20, cacheReadTokens: 10 } }),
  ].join('\n');
  f.write('gate-state.json', {
    schema_version: 1, snapshot_id: 'abc', gate_locked: true, final_status: 'inconclusive', final_reason: 'Reviewer process tree timed out',
    third_party_reviews: [{ round: 1, reviewer: 'dsh', snapshot_id: 'abc', verdict: 'inconclusive', summary: 'Reviewer process tree timed out',
      error_kind: 'timeout', raw_output: ndjson, findings: [] }],
  });
  const detail = await readRunDetail(f.discover());
  const r = detail.run.gate.third_party_reviews[0];
  assert.equal(r.raw_output, '');
  assert.equal(r.thinking, 'Line 1\n\nLine 2');
  assert.equal(r.usage.input_tokens, 50);
  assert.equal(r.usage.output_tokens, 20);
});
