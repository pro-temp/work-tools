import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeUsageReport, TokenPulseService, validateQuery } from '../service.mjs';
import { usage } from './helpers.mjs';

const row = (fields, models) => ({
  inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheCreationTokens: 5, totalTokens: 1115, totalCost: 0.5,
  modelsUsed: models.map(model => model.modelName), modelBreakdowns: models, ...fields,
});
const model = (modelName, fields = {}) => ({ modelName, inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheCreationTokens: 5, cacheCreation1hTokens: 0, cost: 0.5, ...fields });
const REPORT = {
  daily: [row({ period: '2026-11-17', agent: 'all', metadata: { agents: ['claude', 'codex'] }, agents: [
    row({ agent: 'claude' }, [model('claude-opus-5-5')]),
    row({ agent: 'codex' }, [model('gpt-6.1-sol', { missingPricing: true, cost: 0 })]),
  ] }, [model('claude-opus-5-5'), model('gpt-6.1-sol', { missingPricing: true, cost: 0 })])],
  totals: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheCreationTokens: 5, totalTokens: 1115, totalCost: 0.5 },
};

function fakeShell(handler) {
  const calls = [];
  let running = 0;
  let maxRunning = 0;
  const shell = {
    resolve: spec => spec,
    async execute(spec) {
      calls.push(spec);
      return { result: async () => {
        running += 1;
        maxRunning = Math.max(maxRunning, running);
        try { return await handler(spec, calls.length); }
        finally { running -= 1; }
      } };
    },
  };
  return { shell, calls, maxRunning: () => maxRunning };
}

const ok = (text, extra = {}) => ({ exitCode: 0, timedOut: false, aborted: false, stdout: { text, truncated: false }, stderr: { text: '' }, ...extra });

test('RPC parameters are validated once at the boundary', () => {
  assert.throws(() => validateQuery('drop', {}), /Unsupported/);
  assert.throws(() => validateQuery('status', { extra: 1 }), /Unexpected/);
  assert.throws(() => validateQuery('usage', { until: '2026-11-17' }), /Unexpected/);
  assert.throws(() => validateQuery('usage', { since: null, until: '2026-02-30' }), /结束日期/);
  assert.throws(() => validateQuery('usage', { since: '2026-11-18', until: '2026-11-17' }), /晚于/);
  assert.throws(() => validateQuery('usage', { since: "2026-11-17'; rm", until: '2026-11-17' }), /开始日期/);
  validateQuery('usage', { since: null, until: '2026-11-17' });
  validateQuery('quota', {});
});

test('the unified report is reduced to metrics with unpriced markers', () => {
  const [day] = normalizeUsageReport(REPORT);
  assert.equal(day.date, '2026-11-17');
  assert.deepEqual(day.agents.map(agent => [agent.agent, agent.metrics.incomplete]), [['claude', false], ['codex', true]]);
  assert.equal(day.metrics.incomplete, true);
  assert.deepEqual(day.models.map(item => [item.name, item.total, item.incomplete]), [['claude-opus-5-5', 1115, false], ['gpt-6.1-sol', 1115, true]]);
  const noModels = structuredClone(REPORT);
  noModels.daily[0].agents[0].modelBreakdowns = [];
  assert.equal(normalizeUsageReport(noModels)[0].agents[0].metrics.incomplete, true);
  assert.throws(() => normalizeUsageReport({ daily: [] }), /totals/);
  assert.throws(() => normalizeUsageReport({ ...REPORT, daily: [{ ...REPORT.daily[0], totalTokens: -1 }] }), /Token/);
});

test('usage runs one offline ccusage report with an empty config and a raised output limit', async () => {
  const fake = fakeShell(() => ok(JSON.stringify(REPORT)));
  const service = new TokenPulseService({ shell: fake.shell }, { codexHome: '' });
  const result = await service.call('usage', { since: '2026-11-11', until: '2026-11-17' });
  assert.equal(result.days.length, 1);
  const [spec] = fake.calls;
  assert.match(spec.command, /ccusage daily --json --by-agent --offline --since 2026-11-11 --until 2026-11-17 --config '[^']+ccusage\.json'/);
  assert.doesNotMatch(spec.command, /--no-cost/);
  assert.equal(spec.stdoutMaxBytes, 32 * 1024 * 1024);
  assert.equal(spec.timeoutMs, 120000);
  assert.equal(spec.env, undefined);
  assert.ok(spec.signal instanceof AbortSignal);
  assert.equal(existsSync(/--config '([^']+)'/.exec(spec.command)[1]), false);

  const custom = new TokenPulseService({ shell: fakeShell(() => ok(JSON.stringify(REPORT))).shell }, { codexHome: 'D:/codex' });
  assert.deepEqual(custom.codexEnv, { CODEX_HOME: 'D:/codex' });
});

test('missing CLI, failures and truncated output are reported instead of parsed', async () => {
  const cases = [
    [{ exitCode: 127 }, /未找到 ccusage/],
    [{ exitCode: 1, stderr: { text: 'boom' } }, /ccusage 查询失败：boom/],
    [{ timedOut: true, exitCode: null }, /超过 120 秒/],
    [{ stdout: { text: '{"daily":', truncated: true } }, /超过上限/],
    [{ stdout: { text: 'not json', truncated: false } }, /无效 JSON/],
    [{ exitCode: 1, sandbox: { mode: 'workspace-write', denied: true }, stderr: { text: 'Access denied' } }, /沙箱（workspace-write）拒绝访问：Access denied/],
  ];
  for (const [result, message] of cases) {
    const service = new TokenPulseService({ shell: fakeShell(() => ok('', result)).shell }, { codexHome: '' });
    await assert.rejects(service.call('usage', { since: null, until: '2026-11-17' }), message);
  }
});

test('processes are serialized and identical requests share one run', async () => {
  const fake = fakeShell(async () => { await new Promise(resolve => setTimeout(resolve, 20)); return ok(JSON.stringify(REPORT)); });
  const service = new TokenPulseService({ shell: fake.shell }, { codexHome: '' });
  const params = { since: null, until: '2026-11-17' };
  const [first, second, third] = await Promise.all([service.call('usage', params), service.call('usage', params), service.call('usage', { since: '2026-11-17', until: '2026-11-17' })]);
  assert.equal(first, second);
  assert.equal(third.days.length, 1);
  assert.equal(fake.calls.length, 2);
  assert.equal(fake.maxRunning(), 1);
});

test('status reads the resolved path and version', async () => {
  const service = new TokenPulseService({ shell: fakeShell(() => ok('D:\\node\\ccusage.ps1\nccusage 20.0.50\n')).shell }, { codexHome: '' });
  assert.deepEqual(await service.call('status', {}), { installed: true, version: '20.0.50', path: 'D:\\node\\ccusage.ps1', error: null });
  const missing = new TokenPulseService({ shell: fakeShell(() => ok('', { exitCode: 127 })).shell }, { codexHome: '' });
  assert.deepEqual(await missing.call('status', {}), { installed: false, version: null, path: null, error: null });
});

test('only the upgrade asks for full access, and it is not aborted by close', async () => {
  const resolved = [];
  const fake = fakeShell(spec => ok(spec.command.includes('npm install') ? 'added 1 package' : 'C:\\ccusage.ps1\n20.0.51\n'));
  const ctx = { shell: fake.shell, get: name => (name === 'sandboxPolicy' ? { resolve: request => { resolved.push(request); return { mode: request.mode, workspaceRoot: 'C:/w' }; } } : undefined) };
  const service = new TokenPulseService(ctx, { codexHome: '' });
  const result = await service.call('upgrade', {});
  assert.equal(result.status.version, '20.0.51');
  assert.equal(result.output, 'added 1 package');
  assert.deepEqual(resolved, [{ mode: 'danger-full-access' }]);
  assert.match(fake.calls[0].command, /npm install --global ccusage@latest --no-audit --no-fund/);
  assert.equal(fake.calls[0].sandboxPolicy.mode, 'danger-full-access');
  assert.equal(fake.calls[0].signal, undefined);
  assert.equal(fake.calls[0].timeoutMs, 600000);
  assert.equal(fake.calls[1].sandboxPolicy, undefined);
});

test('close aborts running queries and rejects queued work', async () => {
  const fake = fakeShell(spec => new Promise(resolve => spec.signal.addEventListener('abort', () => resolve(ok('', { aborted: true, exitCode: null })), { once: true })));
  const service = new TokenPulseService({ shell: fake.shell }, { codexHome: '' });
  const running = service.call('usage', { since: null, until: '2026-11-17' });
  const queued = service.call('status', {});
  await new Promise(resolve => setTimeout(resolve, 10));
  await service.close();
  await assert.rejects(running, /正在关闭/);
  await assert.rejects(queued, /正在关闭/);
  assert.equal(fake.calls.length, 1);
  assert.throws(() => service.call('status', {}), /正在关闭/);
});

test('quota prices the window sample through the CLI and keeps tokens when pricing fails', async () => {
  const home = mkdtempSync(join(tmpdir(), 'token-board-home-'));
  try {
    const snapshot = { observedAt: '2026-11-15T12:00:00Z', windowStart: 0, limitId: 'codex', limitName: null, planType: 'pro', primary: { usedPercent: 40, windowMinutes: 300, resetsAt: 10 }, secondary: { usedPercent: 25, windowMinutes: 10080, resetsAt: 20 }, estimate: null, estimateError: null, pricingError: null, dailyUsage: [] };
    const sample = { usage: usage(1000, 100), omittedReasons: {}, omittedSessions: 0, includedSessions: 1, replayedForks: 0, independentForks: 0,
      rate: { tokensPerPercent: 220, intervalCount: 4, historicalIntervals: 0, confidence: 'medium' },
      pricingEvents: [{ timestamp: '2026-11-15T11:00:00Z', model: 'gpt-6.1-sol', serviceTier: null, usage: usage(1000, 100) }] };
    const report = { totals: { inputTokens: 1000, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 100, totalTokens: 1100, costUSD: 1.5 }, daily: [{ models: { 'gpt-6.1-sol': { totalTokens: 1100 } } }] };
    const fake = fakeShell(() => ok(JSON.stringify(report)));
    const service = new TokenPulseService({ shell: fake.shell }, { codexHome: home }, async () => ({ snapshot, sample }));
    const result = await service.call('quota', {});
    assert.equal(result.estimate.estimatedTotalTokens, 22000);
    assert.equal(result.estimate.estimatedTotalCostUsd, 30);
    assert.equal(result.estimate.estimatedRemainingTokens, 16500);
    assert.equal(result.estimate.estimatedRemainingCostUsd, 22.5);
    assert.match(fake.calls[0].command, /ccusage codex daily --json --offline --config/);
    assert.ok(fake.calls[0].env.CODEX_HOME.includes('token-board-'));
    assert.equal(existsSync(fake.calls[0].env.CODEX_HOME), false);

    const failing = new TokenPulseService({ shell: fakeShell(() => ok('', { exitCode: 2 })).shell }, { codexHome: home }, async () => ({ snapshot, sample }));
    const degraded = await failing.call('quota', {});
    assert.equal(degraded.estimate.estimatedTotalTokens, 22000);
    assert.equal(degraded.estimate.estimatedTotalCostUsd, null);
    assert.equal(degraded.estimate.unpricedTokens, 1100);
    assert.match(degraded.pricingError, /周期计价失败/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
