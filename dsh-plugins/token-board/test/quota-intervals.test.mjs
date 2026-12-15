import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEstimate, scanCodexQuota } from '../codex-quota.mjs';
import { codexHome, count, counts, limits, meta, unix, usage } from './helpers.mjs';

const START = unix('2026-11-13T00:00:00Z');
const END = START + 7 * 86400;
const at = seconds => new Date(START * 1000 + seconds * 1000).toISOString();
const weekly = (percent, reset = END, options) => limits(percent, reset, options);
const observation = (seconds, rateLimits) => ({
  timestamp: at(seconds), type: 'event_msg', payload: { type: 'token_count', info: null, rate_limits: rateLimits },
});

function fixture(t) {
  const home = codexHome();
  t.after(() => home.dispose());
  return {
    write(id, steps, settings = {}) {
      const rows = steps.map(([time, tokens, rateLimits]) => [at(time), usage(tokens, 0), { rateLimits }]);
      home.write(id + '.jsonl', [meta(at(steps[0][0]), id, settings), ...counts(rows)]);
    },
    records(id, rows, header = meta(rows[0].timestamp, id)) {
      home.write(id + '.jsonl', [header, ...rows]);
    },
    async read(costUsd = null, unpricedTokens = 0) {
      const { snapshot, sample } = await scanCodexQuota({ codexHome: home.root, nowUnix: START + 14400 });
      return applyEstimate(snapshot, sample, { costUsd, unpricedTokens, unpricedModels: [] });
    },
  };
}

test('alternating computers: ignore the 23 to 38 jump, keep the local tokens and project the remaining 60%', async t => {
  const home = fixture(t);
  home.write('work', [
    [0, 40000, weekly(20)], [60, 20000, weekly(20)], [120, 1000000, weekly(21)],
    [180, 980000, weekly(22)], [240, 1050000, weekly(23)],
    [300, 30000, weekly(38)], [360, 990000, weekly(39)], [420, 1000000, weekly(40)],
  ]);
  const { estimate, dailyUsage, incompleteIntervals } = await home.read(5.11);
  assert.equal(estimate.sampledTokens, 5110000);
  assert.equal(dailyUsage.reduce((total, day) => total + day.tokens, 0), 5110000);
  assert.equal(estimate.intervalCount, 4);
  assert.deepEqual(incompleteIntervals, [{
    fromPercent: 38, toPercent: 39, startedAt: at(300), endedAt: at(360),
    tokens: 990000, historical: false, incompleteReason: 'jump',
  }]);
  assert.deepEqual(estimate.intervals.map(row => [row.fromPercent, row.toPercent, row.tokens]), [
    [39, 40, 1000000], [22, 23, 1050000], [21, 22, 980000], [20, 21, 1020000],
  ]);
  assert.equal(estimate.intervals.at(-1).startedAt, at(0));
  assert.equal(estimate.intervals.at(-1).endedAt, at(120));
  assert.equal(estimate.historicalIntervals, 0);
  assert.equal(estimate.confidence, 'medium');
  assert.equal(estimate.tokensPerPercent, 1010000);
  assert.equal(estimate.estimatedTotalTokens, 101000000);
  assert.equal(estimate.estimatedRemainingTokens, 60600000);
  assert.ok(Math.abs(estimate.estimatedTotalCostUsd - 101) < 1e-9);
  assert.ok(Math.abs(estimate.estimatedRemainingCostUsd - 60.6) < 1e-9);
});

test('resume after a 33-minute gap and tolerate one-second reset jitter throughout the next three steps', async t => {
  const home = fixture(t);
  home.write('work', [
    [0, 0, weekly(44)], [1975, 0, weekly(44)], [2025, 161359, weekly(45)],
    [3150, 7500000, weekly(45)], [4132, 256126, weekly(45, END + 1)], [4133, 0, weekly(45)],
    [4906, 8049780, weekly(46)], [5622, 12000000, weekly(46, END + 1)], [5623, 3000000, weekly(46)],
    [5758, 3000000, weekly(46, END + 1)], [5760, 1500000, weekly(46)], [5899, 125554, weekly(46, END + 1)],
    [5903, 201215, weekly(46)], [5910, 201314, weekly(47)],
    [6135, 7123123, weekly(47, END + 1)], [6162, 0, weekly(47)], [6568, 14679186, weekly(48)],
  ]);
  const { estimate, incompleteIntervals, dailyUsage } = await home.read();
  assert.deepEqual(incompleteIntervals, [{
    fromPercent: 44, toPercent: 45, startedAt: at(1975), endedAt: at(2025),
    tokens: 161359, historical: false, incompleteReason: 'gap',
  }]);
  assert.deepEqual(estimate.intervals.map(r => [r.fromPercent, r.toPercent, r.tokens]), [
    [47, 48, 21802309], [46, 47, 20028083], [45, 46, 15805906],
  ]);
  assert.equal(estimate.tokensPerPercent, 20028083);
  assert.equal(estimate.intervalCount, 3);
  assert.equal(estimate.sampledTokens, 161359 + 15805906 + 20028083 + 21802309);
  assert.equal(dailyUsage.reduce((sum, row) => sum + row.tokens, 0), estimate.sampledTokens);
});

test('the 60-second tolerance includes both endpoints but cannot walk to a different reset', async t => {
  const home = fixture(t);
  home.write('drift', [
    [0, 0, weekly(0)], [70, 100, weekly(0, END - 60)], [80, 200, weekly(1, END + 60)],
    [90, 8000, weekly(1, END + 61)], [100, 7000, weekly(2)], [110, 500, weekly(3)],
  ]);
  const { estimate } = await home.read();
  assert.deepEqual(estimate.intervals.map(r => r.tokens), [500, 300]);
  assert.equal(estimate.sampledTokens, 15800);
});

test('repeated refreshes keep all 15 weekly intervals when the latest primary reset jitters', async t => {
  const home = fixture(t);
  const primary = (percent, offset) => ({
    ...limits(0, END, { weekly: false }), primary: { used_percent: percent, window_minutes: 10080, resets_at: END + offset },
  });
  home.write('week', Array.from({ length: 16 }, (_, i) => [i * 60, 100, primary(39 + i, 0)]));
  home.write('prior-cycle', [[-4, 5000, primary(88, -604800)], [-3, 5000, primary(89, -604800)]]);
  for (const [i, offset] of [2, 0, 4, 0, 4, 5, -60, 60].entries()) {
    home.records('refresh', [observation(1000 + i, primary(54, offset))]);
    const result = await home.read(1.6);
    assert.equal(result.observedAt, at(1000 + i));
    assert.deepEqual(result.primary, { usedPercent: 54, windowMinutes: 10080, resetsAt: END });
    assert.equal(result.windowStart, START);
    assert.equal(result.estimate.intervalCount, 15);
    assert.equal(result.estimate.historicalIntervals, 0);
    assert.equal(result.estimate.sampledTokens, 1600);
    assert.equal(result.estimate.estimatedRemainingTokens, 4600);
    assert.equal(result.dailyUsage.reduce((sum, row) => sum + row.tokens, 0), 1600);
  }
});

test('only eligible observations vote, while the latest progress and other window stay intact', async t => {
  const home = fixture(t);
  home.write('start', [[0, 100, weekly(0)], [60, 200, weekly(1)], [120, 300, weekly(2)]]);
  for (const [id, options] of [['other-plan', { planType: 'pro' }], ['legacy', { limitId: null }], ['other-provider', {}]]) {
    home.write(id, Array.from({ length: 6 }, (_, i) => [130 + i, 0, weekly(2, END + 50, options)]),
      id === 'other-provider' ? { model_provider: 'custom' } : {});
  }
  home.write('latest', [[180, 400, weekly(3, END + 4)], [240, 500, weekly(4, END + 4)]]);
  const result = await home.read();
  assert.equal(result.secondary.resetsAt, END);
  assert.equal(result.secondary.usedPercent, 4);
  assert.equal(result.primary.resetsAt, END + 4 - 3600);
  assert.equal(result.estimate.sampledTokens, 1500);
  assert.equal(result.estimate.estimatedRemainingTokens, 28800);
});

test('expired observations cannot move a new cycle back across its boundary', async t => {
  const home = fixture(t);
  home.write('previous', [[-60, 90, weekly(98, START)], [-20, 100, weekly(99, START)], [-1, 110, weekly(100, START)]]);
  home.write('current', [[1, 200, weekly(0)], [20, 300, weekly(1)]]);
  const result = await home.read();
  assert.equal(result.windowStart, START);
  assert.equal(result.secondary.resetsAt, END);
  assert.equal(result.estimate.sampledTokens, 500);
  assert.deepEqual(result.estimate.intervals.filter(r => !r.historical).map(r => r.tokens), [300]);
});

test('partial-only scans retain local cost and rows while waiting, then count the next whole step', async t => {
  const home = fixture(t);
  home.write('late', [[2400, 500, weekly(25)], [2410, 10, weekly(26)]]);
  const pending = await home.read(0.25);
  assert.equal(pending.estimate, null);
  assert.equal(pending.pendingSample.sampledTokens, 510);
  assert.equal(pending.pendingSample.sampledCostUsd, 0.25);
  assert.equal(pending.incompleteIntervals[0].incompleteReason, 'lateStart');
  home.write('resume', [[4210, 3000, weekly(27)], [6011, 1000, weekly(27)], [6020, 5, weekly(28)]]);
  const next = await home.read();
  assert.deepEqual(next.incompleteIntervals.map(r => r.tokens), [10, 5]);
  assert.equal(next.estimate.intervalCount, 1);
  assert.equal(next.estimate.tokensPerPercent, 3000);
  assert.equal(next.estimate.confidence, 'low');
});

test('fractional steps keep actual tokens separate from the rate when an interval spans more than 1%', async t => {
  const home = fixture(t);
  home.write('fractions', [[0, 30, weekly(11)], [5, 500, weekly(11.75)], [10, 1000, weekly(12.5)], [15, 100, weekly(13)]]);
  const { estimate } = await home.read(null, 1630);
  assert.deepEqual(estimate.intervals, [{
    fromPercent: 11, toPercent: 12.5, startedAt: at(0), endedAt: at(10),
    tokens: 1500, tokensPerPercent: 1000, historical: false,
  }]);
  assert.equal(estimate.sampledTokens, 1630);
  assert.equal(estimate.tokensPerPercent, 1000);
  assert.equal(estimate.estimatedTotalCostUsd, null);
});

test('combine separate rate and usage events across sessions, with exact subsecond cutoff', async t => {
  const home = fixture(t);
  home.records('quota', [
    observation(0, weekly(5)), observation(1, weekly(5)), observation(2, weekly(5.5)), observation(3.1, weekly(6)),
  ]);
  home.write('one', [[0.5, 100], [1, 50], [3.09, 70], [3.11, 9000]]);
  home.write('two', [[1.2, 120], [2, 60]]);
  home.records('later-marker', [
    { timestamp: at(3.01), type: 'token_usage_record', payload: { response_id: 'late', usage: usage(3000, 0) } },
    { timestamp: at(3.12), type: 'compacted', payload: { compaction_response_id: 'late' } },
  ]);
  home.write('custom', [[1, 6000, weekly(10)]], { model_provider: 'custom' });
  const { estimate } = await home.read();
  assert.equal(estimate.intervalCount, 1);
  assert.equal(estimate.tokensPerPercent, 400);
  assert.equal(estimate.intervals[0].tokens, 400);
  assert.equal(estimate.intervals[0].endedAt, at(3.1));
  assert.equal(estimate.sampledTokens, 400);
  assert.equal(estimate.includedSessions, 2);
  assert.equal(estimate.confidence, 'low');
  assert.equal(estimate.estimatedTotalCostUsd, null);
});

test('a stale snapshot cannot count the same percentage twice or inflate confidence', async t => {
  const home = fixture(t);
  home.write('live', [
    [0, 100, weekly(10)], [10, 1000, weekly(11)], [20, 50, weekly(10)], [30, 60, weekly(11)],
    [40, 1010, weekly(12)], [50, 990, weekly(13)],
  ]);
  const { estimate } = await home.read();
  assert.equal(estimate.intervalCount, 3);
  assert.equal(estimate.sampledTokens, 3210);
  assert.equal(estimate.tokensPerPercent, 1000);
  assert.equal(estimate.confidence, 'medium');
});

test('unstable rates and omitted sessions lower confidence, missing samples retain omission reasons', async t => {
  const home = fixture(t);
  home.write('mixed', [[0, 20, weekly(0)], [1, 10, weekly(1)], [2, 100, weekly(2)], [3, 800, weekly(3)]]);
  const mixed = (await home.read()).estimate;
  assert.equal(mixed.tokensPerPercent, 100);
  assert.equal(mixed.confidence, 'low');
  home.write('orphan', [[5, 900]], { forked_from_id: 'missing' });
  home.write('steady', [[6, 100, weekly(4)], [7, 100, weekly(5)]]);
  const partial = (await home.read()).estimate;
  assert.equal(partial.omittedSessions, 1);
  assert.equal(partial.intervalCount, 5);
  assert.equal(partial.confidence, 'low');
  home.write('mixed', [[0, 20, weekly(0)]]);
  home.write('steady', [[6, 10, weekly(8)]]);
  const pending = await home.read();
  assert.equal(pending.estimate, null);
  assert.deepEqual(pending.pendingSample.omittedReasons, { missingParent: 1 });
  assert.equal(pending.pendingSample.sampledTokens, 30);
});

test('idle gaps, rollbacks, foreign plans, pool changes and empty steps cannot bridge a sample', async t => {
  const home = fixture(t);
  home.write('breaks', [
    [0, 20, weekly(20)], [1801, 20000, weekly(21)], [1810, 11000, weekly(9)],
    [1820, 5000, weekly(10, END, { planType: 'pro' })], [1830, 4000, weekly(11)],
    [1840, 0, weekly(12)], [1850, 2500, weekly(13, END, { limitId: null })],
    [1860, 2000, weekly(14)], [1870, 10, weekly(15)], [1880, 30, weekly(16)],
  ]);
  const { estimate, incompleteIntervals } = await home.read();
  assert.equal(estimate.intervalCount, 1);
  assert.equal(incompleteIntervals[0].tokens, 10);
  assert.equal(estimate.tokensPerPercent, 30);
  assert.equal(estimate.estimatedTotalTokens, 3000);
});

test('new cycle borrows only comparable historical rates, even at 0%, without importing old totals or prices', async t => {
  const home = fixture(t);
  home.write('old', [
    [-800, 50, weekly(63, START)], [-700, 200, weekly(64, START + 1)], [-600, 210, weekly(65, START)], [-500, 200, weekly(66, START - 1)], [-400, 190, weekly(67, START)],
    [-300, 700, weekly(68, START, { planType: 'pro' })], [-200, 700, weekly(69, START, { planType: 'pro' })],
  ]);
  home.records('new', [observation(2, weekly(0))]);
  const { estimate, dailyUsage } = await home.read();
  assert.equal(estimate.historicalIntervals, 3);
  assert.ok(estimate.intervals.every(row => row.historical));
  assert.equal(estimate.intervalCount, 3);
  assert.equal(estimate.confidence, 'low');
  assert.equal(estimate.estimatedTotalTokens, 20000);
  assert.equal(estimate.estimatedRemainingTokens, 20000);
  assert.equal(estimate.estimatedTotalCostUsd, null);
  assert.equal(estimate.includedSessions, 0);
  assert.equal(estimate.sampledTokens, 0);
  assert.equal(dailyUsage.every(day => day.tokens === 0), true);

  home.write('local', [[10, 100, weekly(1)]]);
  const mixed = (await home.read(1)).estimate;
  assert.equal(mixed.historicalIntervals, 2);
  assert.deepEqual(mixed.intervals.map(row => [row.historical, row.tokens, row.endedAt]), [
    [false, 100, at(10)], [true, 190, at(-400)], [true, 200, at(-500)],
  ]);
  assert.equal(mixed.tokensPerPercent, 190);
  assert.equal(mixed.sampledTokens, 100);
  assert.equal(mixed.estimatedTotalCostUsd, 190);
  home.write('more', [[20, 110, weekly(2)], [30, 100, weekly(3)]]);
  const fresh = (await home.read()).estimate;
  assert.equal(fresh.historicalIntervals, 0);
  assert.equal(fresh.intervals.length, fresh.intervalCount);
  assert.ok(fresh.intervals.every(row => !row.historical));
  assert.equal(fresh.tokensPerPercent, 100);
  assert.equal(fresh.confidence, 'medium');
});

test('primary-only windows ignore weekly history, keep partial pricing and project zero left at 100%', async t => {
  const home = fixture(t);
  const primary = percent => ({
    ...limits(0, END, { weekly: false }), primary: { used_percent: percent, window_minutes: 300, resets_at: START + 18000 },
  });
  home.write('old', [[-500, 10000, weekly(60, START)], [-400, 20000, weekly(61, START)]]);
  home.write('primary', [[0, 600, primary(99)], [10, 400, primary(100)]]);
  const { estimate } = await home.read(2, 200);
  assert.equal(estimate.intervalCount, 1);
  assert.equal(estimate.historicalIntervals, 0);
  assert.equal(estimate.estimatedTotalTokens, 40000);
  assert.equal(estimate.estimatedTotalCostUsd, 80);
  assert.equal(estimate.unpricedTokens, 200);
  assert.equal(estimate.estimatedRemainingTokens, 0);
  assert.equal(estimate.estimatedRemainingCostUsd, 0);
});

test('deduplicated fork and compaction deltas also drive the rate, without double counting repeated counters', async t => {
  const home = fixture(t);
  const first = count(at(0), usage(10, 0), usage(10, 0), { ordinal: 1, rateLimits: weekly(50) });
  home.records('parent', [
    first, count(at(1), usage(10, 0), usage(10, 0), { ordinal: 2, rateLimits: weekly(50) }),
    { timestamp: at(2), type: 'token_usage_record', payload: { response_id: 'r', usage: usage(80, 0) } },
    { timestamp: at(3), type: 'compacted', payload: { compaction_response_id: 'r' } },
    count(at(4), usage(30, 0), usage(20, 0), { ordinal: 3, rateLimits: weekly(51) }),
  ]);
  home.records('child', [
    first, count(at(6), usage(110, 0), usage(100, 0), { ordinal: 2, rateLimits: weekly(52) }),
  ], meta(at(5), 'child', { forked_from_id: 'parent', forked_from_ordinal_exclusive: 1 }));
  const { estimate } = await home.read();
  assert.equal(estimate.sampledTokens, 210);
  assert.deepEqual(estimate.intervals.map(row => row.tokens), [100, 100]);
  assert.equal(estimate.intervalCount, 2);
  assert.equal(estimate.tokensPerPercent, 100);
});
