import assert from 'node:assert/strict';
import { utimesSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import {
  applyEstimate, collectWindowSample, findLatestQuota, listCodexLogs, quotaCandidatesInFile, scanCodexQuota, sessionsDirectory,
} from '../codex-quota.mjs';
import { codexHome, count, counts, limits, meta, turn, unix, usage } from './helpers.mjs';

const RESETS = unix('2026-11-20T00:00:00Z');
const WINDOW_START = RESETS - 604800;
const OBSERVED = unix('2026-11-15T12:00:00Z');
const NOW = unix('2026-11-15T12:30:00Z');
const localKey = seconds => {
  const date = new Date(seconds * 1000);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

async function sample(home) {
  const files = await listCodexLogs(sessionsDirectory(home.root));
  return (await collectWindowSample(files, WINDOW_START, OBSERVED)).sample;
}

test('one snapshot clips local totals and prices without dividing them by account usage', async () => {
  const home = codexHome();
  try {
    home.write('rollout-a.jsonl', [
      meta('2026-11-12T10:00:00Z', 'a'), turn('2026-11-12T10:00:00Z', 'gpt-6.1-sol'),
      { timestamp: '2026-11-12T10:00:30Z', type: 'response_item', payload: { type: 'message', content: 'not parsed {' } },
      ...counts([
        ['2026-11-12T10:01:00Z', usage(1000, 100)],
        ['2026-11-13T01:00:00Z', usage(2000, 200)],
        ['2026-11-15T12:00:00Z', usage(3000, 300), { rateLimits: limits(30, RESETS) }],
        ['2026-11-15T13:00:00Z', usage(4000, 400)],
      ]),
    ]);
    const scan = await scanCodexQuota({ codexHome: home.root, nowUnix: NOW });
    assert.equal(scan.snapshot.observedAt, '2026-11-15T12:00:00Z');
    assert.equal(scan.snapshot.planType, 'plus');
    assert.equal(scan.snapshot.windowStart, WINDOW_START);
    assert.deepEqual(scan.snapshot.secondary, { usedPercent: 30, windowMinutes: 10080, resetsAt: RESETS });
    assert.equal(scan.sample.usage.total_tokens, 5500);
    assert.equal(scan.sample.includedSessions, 1);
    assert.deepEqual(scan.sample.pricingEvents.map(event => [event.model, event.usage.total_tokens]), [['gpt-6.1-sol', 2200], ['gpt-6.1-sol', 3300]]);
    const days = Object.fromEntries(scan.snapshot.dailyUsage.map(day => [day.date, day.tokens]));
    assert.equal(days[localKey(unix('2026-11-13T01:00:00Z'))] + days[localKey(OBSERVED)], 5500);
    assert.equal(scan.snapshot.dailyUsage[0].date, localKey(WINDOW_START));
    assert.equal(scan.snapshot.dailyUsage.at(-1).date, localKey(OBSERVED));
    const result = applyEstimate(scan.snapshot, scan.sample, { costUsd: 0.6, unpricedTokens: 0, unpricedModels: [] });
    assert.equal(result.estimate, null);
    assert.equal(result.pendingSample.sampledTokens, 5500);
    assert.equal(result.pendingSample.sampledCostUsd, 0.6);
  } finally {
    home.dispose();
  }
});

test('the standard Codex pool wins over newer independent pools and non-openai providers', async () => {
  const home = codexHome();
  try {
    home.write('standard.jsonl', [meta('2026-11-15T09:00:00Z', 's'), count('2026-11-15T10:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(20, RESETS) })]);
    home.write('spark.jsonl', [meta('2026-11-15T09:00:00Z', 'k'), count('2026-11-15T11:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(90, RESETS, { limitId: 'codex_bengalfox' }) })]);
    home.write('custom.jsonl', [meta('2026-11-15T09:00:00Z', 'c', { model_provider: 'custom' }), count('2026-11-15T11:30:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(70, RESETS) })]);
    home.write('future.jsonl', [meta('2026-11-15T09:00:00Z', 'f'), count('2026-11-15T14:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(80, RESETS) })]);
    const snapshot = await findLatestQuota(await listCodexLogs(sessionsDirectory(home.root)), NOW);
    assert.equal(snapshot.observedAt, '2026-11-15T10:00:00Z');
    assert.equal(snapshot.secondary.used_percent, 20);

    const legacy = codexHome();
    try {
      legacy.write('legacy.jsonl', [meta('2026-11-15T09:00:00Z', 'l'), count('2026-11-15T10:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: { ...limits(10, RESETS), limit_id: null } })]);
      assert.equal((await findLatestQuota(await listCodexLogs(sessionsDirectory(legacy.root)), NOW)).secondary.used_percent, 10);
    } finally {
      legacy.dispose();
    }
  } finally {
    home.dispose();
  }
});

test('a session still being appended with a stale mtime is not skipped', async () => {
  const home = codexHome();
  try {
    const older = home.write('older.jsonl', [meta('2026-11-15T09:00:00Z', 'o'), count('2026-11-15T10:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(20, RESETS) })]);
    const live = home.write('live.jsonl', [meta('2026-11-15T08:00:00Z', 'l'), count('2026-11-15T11:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(35, RESETS) })]);
    // Windows leaves mtime at the open time while Codex appends through a held handle.
    utimesSync(older, new Date('2026-11-15T10:00:00Z'), new Date('2026-11-15T10:00:00Z'));
    utimesSync(live, new Date('2026-11-15T08:00:00Z'), new Date('2026-11-15T08:00:00Z'));
    const snapshot = await findLatestQuota(await listCodexLogs(sessionsDirectory(home.root)), NOW);
    assert.equal(snapshot.observedAt, '2026-11-15T11:00:00Z');
    assert.equal(snapshot.secondary.used_percent, 35);
  } finally {
    home.dispose();
  }
});

test('a quota event before the last 1 MiB tail block is still found', async () => {
  const home = codexHome();
  try {
    const padding = Array.from({ length: 1300 }, (_, index) => JSON.stringify({ timestamp: '2026-11-15T10:00:01Z', type: 'response_item', payload: { text: `${index}`.padEnd(1000, 'x') } }));
    const path = home.write('tail.jsonl', [meta('2026-11-15T09:00:00Z', 't'), count('2026-11-15T10:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(15, RESETS) }), ...padding]);
    const [candidate] = await quotaCandidatesInFile(path, NOW);
    assert.equal(candidate.snapshot.observedAt, '2026-11-15T10:00:00Z');
    assert.equal(candidate.pool, 'standard');
  } finally {
    home.dispose();
  }
});

test('a session header after a large first record is still read', async () => {
  const home = codexHome();
  try {
    const large = JSON.stringify({ timestamp: '2026-11-15T09:00:00Z', type: 'response_item', payload: { text: 'x'.repeat(40 * 1024) } });
    home.write('late-header.jsonl', [large, meta('2026-11-15T09:00:01Z', 'h'), count('2026-11-15T10:00:00Z', usage(1, 1), usage(1, 1), { rateLimits: limits(12, RESETS) })]);
    assert.equal((await findLatestQuota(await listCodexLogs(sessionsDirectory(home.root)), NOW)).secondary.used_percent, 12);
  } finally {
    home.dispose();
  }
});

test('counter resets and Spark usage advance the baseline without counting', async () => {
  const home = codexHome();
  try {
    home.write('reset.jsonl', [
      meta('2026-11-13T09:00:00Z', 'r'), turn('2026-11-13T09:00:00Z', 'gpt-6.1-sol'),
      count('2026-11-13T10:00:00Z', usage(100, 10), usage(100, 10)),
      count('2026-11-13T10:01:00Z', usage(200, 20), usage(100, 10)),
      count('2026-11-13T10:02:00Z', usage(50, 5), usage(50, 5)),
      count('2026-11-13T10:03:00Z', usage(80, 8), usage(30, 3)),
      turn('2026-11-13T10:04:00Z', 'gpt-5.3-codex-spark'),
      count('2026-11-13T10:05:00Z', usage(180, 18), usage(100, 10)),
      turn('2026-11-13T10:06:00Z', 'gpt-6.1-sol'),
      count('2026-11-13T10:07:00Z', usage(190, 19), usage(10, 1)),
    ]);
    assert.equal((await sample(home)).usage.total_tokens, 110 + 110 + 33 + 11);
  } finally {
    home.dispose();
  }
});

test('a verified fork skips the inherited prefix up to its ordinal boundary', async () => {
  const home = codexHome();
  try {
    const parent = counts([['2026-11-13T02:01:00Z', usage(100, 10), { ordinal: 1 }], ['2026-11-13T02:02:00Z', usage(200, 20), { ordinal: 2 }], ['2026-11-13T02:03:00Z', usage(300, 30), { ordinal: 3 }]]);
    home.write('parent.jsonl', [meta('2026-11-13T02:00:00Z', 'p'), turn('2026-11-13T02:00:00Z', 'gpt-6.1-sol'), ...parent]);
    home.write('child.jsonl', [
      meta('2026-11-13T03:00:00Z', 'c', { forked_from_id: 'p', forked_from_ordinal_exclusive: 2 }), turn('2026-11-13T03:00:00Z', 'gpt-6.1-sol'),
      parent[0], parent[1], ...counts([['2026-11-13T03:01:00Z', usage(1000, 100), { ordinal: 3 }], ['2026-11-13T03:02:00Z', usage(2000, 200), { ordinal: 4 }]], usage(300, 30)),
    ]);
    const result = await sample(home);
    assert.equal(result.usage.total_tokens, 660 + 3300);
    assert.equal(result.includedSessions, 2);
    assert.equal(result.replayedForks, 0);
  } finally {
    home.dispose();
  }
});

test('a fork replaying parent statistics at creation is deduplicated as a replay', async () => {
  const home = codexHome();
  try {
    const parent = counts([['2026-11-13T04:01:00Z', usage(100, 10)], ['2026-11-13T04:02:00Z', usage(200, 20)], ['2026-11-13T04:03:00Z', usage(300, 30)]]);
    home.write('parent.jsonl', [meta('2026-11-13T04:00:00Z', 'rp'), turn('2026-11-13T04:00:00Z', 'gpt-6.1-sol'), ...parent]);
    const replay = parent.map((record, index) => ({ ...record, timestamp: ['2026-11-13T05:00:00.500Z', '2026-11-13T05:00:01.000Z', '2026-11-13T05:00:01.500Z'][index] }));
    home.write('child.jsonl', [
      meta('2026-11-13T05:00:00Z', 'rc', { forked_from_id: 'rp' }), turn('2026-11-13T05:00:00Z', 'gpt-6.1-sol'),
      ...replay, ...counts([['2026-11-13T05:10:00Z', usage(1000, 100)], ['2026-11-13T05:20:00Z', usage(2000, 200)]], usage(600, 60)),
    ]);
    const result = await sample(home);
    assert.equal(result.usage.total_tokens, 660 + 3300);
    assert.equal(result.replayedForks, 1);
  } finally {
    home.dispose();
  }
});

test('a fork counting from zero without overlap is included as independent', async () => {
  const home = codexHome();
  try {
    home.write('parent.jsonl', [meta('2026-11-13T06:00:00Z', 'ip'), turn('2026-11-13T06:00:00Z', 'gpt-6.1-sol'),
      ...counts([['2026-11-13T06:01:00Z', usage(100, 10)], ['2026-11-13T06:02:00Z', usage(200, 20)], ['2026-11-13T06:03:00Z', usage(300, 30)]])]);
    home.write('child.jsonl', [meta('2026-11-13T07:00:00Z', 'ic', { forked_from_id: 'ip' }), turn('2026-11-13T07:00:00Z', 'gpt-6.1-sol'),
      ...counts([['2026-11-13T07:00:10Z', usage(500, 50)], ['2026-11-13T07:01:00Z', usage(600, 60)], ['2026-11-13T07:02:00Z', usage(700, 70)]])]);
    const result = await sample(home);
    assert.equal(result.usage.total_tokens, 660 + 1980);
    assert.equal(result.independentForks, 1);
  } finally {
    home.dispose();
  }
});

test('forks without a parent log and unreadable logs are reported, not counted', async () => {
  const home = codexHome();
  try {
    home.write('orphan.jsonl', [meta('2026-11-13T07:00:00Z', 'o', { forked_from_id: 'ghost' }), turn('2026-11-13T07:00:00Z', 'gpt-6.1-sol'),
      ...counts([['2026-11-13T07:01:00Z', usage(500, 50)]])]);
    home.write('broken.jsonl', [meta('2026-11-13T08:00:00Z', 'b'), count('2026-11-13T08:01:00Z', { ...usage(1, 1), input_tokens: -5 }, usage(1, 1))]);
    home.write('fine.jsonl', [meta('2026-11-13T08:00:00Z', 'f'), turn('2026-11-13T08:00:00Z', 'gpt-6.1-sol'), ...counts([['2026-11-13T08:01:00Z', usage(40, 4)]])]);
    const result = await sample(home);
    assert.equal(result.usage.total_tokens, 44);
    assert.equal(result.includedSessions, 1);
    assert.deepEqual(result.omittedReasons, { missingParent: 1, readFailed: 1 });
    assert.equal(result.omittedSessions, 2);
  } finally {
    home.dispose();
  }
});

test('uncovered compaction requests are added once; covered ones are not double counted', async () => {
  const home = codexHome();
  try {
    const record = (timestamp, id, value) => ({ timestamp, type: 'token_usage_record', payload: { response_id: id, usage: value } });
    const marker = (timestamp, id) => ({ timestamp, type: 'compacted', payload: { compaction_response_id: id, message: 'summary is never read' } });
    home.write('compact.jsonl', [meta('2026-11-13T08:00:00Z', 'cmp'), turn('2026-11-13T08:00:00Z', 'gpt-6.1-sol'),
      count('2026-11-13T08:01:00Z', usage(100, 10), usage(100, 10)), record('2026-11-13T08:02:00Z', 'r1', { ...usage(5000, 500), total_tokens: 0 }),
      marker('2026-11-13T08:03:00Z', 'r1'), count('2026-11-13T08:04:00Z', usage(200, 20), usage(100, 10))]);
    home.write('covered.jsonl', [meta('2026-11-13T09:00:00Z', 'cov'), turn('2026-11-13T09:00:00Z', 'gpt-6.1-sol'),
      count('2026-11-13T09:01:00Z', usage(100, 10), usage(100, 10)), record('2026-11-13T09:02:00Z', 'r2', usage(300, 30)),
      marker('2026-11-13T09:03:00Z', 'r2'), count('2026-11-13T09:04:00Z', usage(400, 40), usage(300, 30))]);
    const result = await sample(home);
    assert.equal(result.usage.total_tokens, (110 + 110 + 5500) + (110 + 330));
    assert.equal(result.pricingEvents.filter(event => event.usage.total_tokens === 5500).length, 1);
  } finally {
    home.dispose();
  }
});

test('expired snapshots are rejected and zero progress without history waits for a full interval', async () => {
  const home = codexHome();
  try {
    home.write('a.jsonl', [meta('2026-11-15T09:00:00Z', 'a'), turn('2026-11-15T09:00:00Z', 'gpt-6.1-sol'),
      count('2026-11-15T12:00:00Z', usage(10, 1), usage(10, 1), { rateLimits: limits(0, RESETS) })]);
    const expired = await scanCodexQuota({ codexHome: home.root, nowUnix: RESETS });
    assert.equal(expired.sample, null);
    assert.match(expired.snapshot.estimateError, /已过期/);
    const scan = await scanCodexQuota({ codexHome: home.root, nowUnix: NOW });
    const result = applyEstimate(scan.snapshot, scan.sample, { costUsd: null, unpricedTokens: 0, unpricedModels: [] });
    assert.equal(result.estimate, null);
    assert.equal(result.estimateError, null);
    assert.equal(result.pendingSample.sampledTokens, 11);
  } finally {
    home.dispose();
  }
});

test('an empty or missing sessions directory yields no snapshot', async () => {
  const home = codexHome();
  try {
    writeFileSync(`${home.root}/sessions/2026/11/notes.txt`, 'not a log');
    assert.equal(await scanCodexQuota({ codexHome: home.root, nowUnix: NOW }), null);
    assert.equal(await scanCodexQuota({ codexHome: `${home.root}/missing`, nowUnix: NOW }), null);
  } finally {
    home.dispose();
  }
});
