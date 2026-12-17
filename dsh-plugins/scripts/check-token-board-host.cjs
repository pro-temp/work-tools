// Loads the token-board Host into the installed DSH runtime's Cordis, Typert Gateway,
// Remote Access and Connection services. The shell is faked with recorded ccusage JSON;
// the quota scan runs the real Worker against a synthetic Codex home.
const assert = require('node:assert/strict');
const { mountWindow, resolveAuthPeers } = require('./check-ui-connection.cjs');
const { registerHooks, createRequire } = require('node:module');
const { mkdtempSync, mkdirSync, rmSync, realpathSync, writeFileSync } = require('node:fs');
const { dirname, join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const usage = (input, output) => ({ input_tokens: input, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output });
const metrics = { inputTokens: 40, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, totalTokens: 42, totalCost: 0.25 };
const breakdown = { modelName: 'gpt-6.1-sol', inputTokens: 40, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0, cost: 0.25 };
const REPORT = { daily: [{ period: '2026-11-17', agent: 'all', ...metrics, modelsUsed: ['gpt-6.1-sol'], modelBreakdowns: [breakdown], metadata: { agents: ['codex'] },
  agents: [{ agent: 'codex', ...metrics, modelsUsed: ['gpt-6.1-sol'], modelBreakdowns: [breakdown] }] }], totals: metrics };

async function main() {
  const runtime = createRequire(join(process.argv[2], 'package.json'));
  const external = new Map(['@deepseek-ai/schemastery', '@deepseek-ai/dsh-typert-protocol'].map(name => [name, pathToFileURL(runtime.resolve(name)).href]));
  const hook = registerHooks({ resolve(specifier, context, next) { return next(external.has(specifier) ? external.get(specifier) : specifier, context); } });
  const { Context, Service } = runtime('@deepseek-ai/cordis');
  const { TypertRegistry } = runtime('@deepseek-ai/dsh-typert-registry');
  const { RemoteAccessService } = runtime('@deepseek-ai/dsh-api-remote-access');
  const { TypertGatewayService } = runtime('@deepseek-ai/dsh-api-gateway');
  const { Peer, rpcErrorSchema } = runtime('@deepseek-ai/dsh-client-connection');
  mkdirSync(resolve(__dirname, '../.scratch/token-board'), { recursive: true });
  const directory = mkdtempSync(resolve(__dirname, '../.scratch/token-board/host-'));
  const sessions = join(directory, 'sessions', '2026');
  mkdirSync(sessions, { recursive: true });
  const now = Math.floor(Date.now() / 1000);
  const at = seconds => new Date((now + seconds) * 1000).toISOString();
  const limits = { limit_id: 'codex', plan_type: 'pro', primary: { used_percent: 10, window_minutes: 300, resets_at: now + 3600 }, secondary: { used_percent: 25, window_minutes: 10080, resets_at: now + 86400 } };
  writeFileSync(join(sessions, 'rollout.jsonl'), [
    { timestamp: at(-600), type: 'session_meta', payload: { id: 'host-check', model_provider: 'openai' } },
    { timestamp: at(-600), type: 'turn_context', payload: { model: 'gpt-6.1-sol' } },
    { timestamp: at(-540), type: 'event_msg', payload: {
      type: 'token_count', info: null, rate_limits: { ...limits, secondary: { ...limits.secondary, used_percent: 21 } },
    } },
    ...[22, 23, 24, 25].map((used, i) => ({
      timestamp: at(-480 + i * 60), type: 'event_msg', payload: {
        type: 'token_count',
        info: { total_token_usage: usage(100 + i * 300, 10 + i * 30), last_token_usage: i === 0 ? usage(100, 10) : usage(300, 30) },
        rate_limits: { ...limits, secondary: { ...limits.secondary, used_percent: used, resets_at: limits.secondary.resets_at + [0, 1, 0, 5][i] } },
      },
    })),
  ].map(record => JSON.stringify(record)).join('\n') + '\n');

  const plugin = await import(pathToFileURL(resolve(__dirname, '../token-board/index.js')));
  const root = new Context();
  const commands = [];
  let installed = true;
  try {
    await root.plugin(TypertRegistry);
    await root.plugin(RemoteAccessService);
    await root.plugin(TypertGatewayService);
    resolveAuthPeers(root, runtime);
    const browser = await mountWindow(root, runtime);
    await root.plugin(ctx => {
      const shell = new Service(ctx, 'shell');
      shell.resolve = value => value;
      shell.execute = async spec => {
        commands.push(spec);
        const text = spec.command.includes('codex daily')
          ? JSON.stringify({ totals: { inputTokens: 1000, cacheReadTokens: 0, cacheCreationTokens: 0, outputTokens: 100, totalTokens: 1100, costUSD: 2 }, daily: [{ models: { 'gpt-6.1-sol': { totalTokens: 1100 } } }] })
          : spec.command.includes('--version') ? 'C:\\node\\ccusage.ps1\nccusage 20.0.50\n' : JSON.stringify(REPORT);
        return { result: async () => ({ exitCode: installed ? 0 : 127, timedOut: false, aborted: false, stdout: { text: installed ? text : '', truncated: false }, stderr: { text: '' } }) };
      };
    });
    const fiber = root.plugin(plugin, { codexHome: directory });
    await fiber;
    const apiOwner = new Peer(root, { principal: { kind: 'owner' } });
    const guest = new Peer(root, { principal: { kind: 'test-guest' } });
    const invoke = (action, params, peer = browser) => root.typertGateway.invoke({ namespace: 'tokenBoard', method: 'request', args: { action, params }, peer });

    assert.deepEqual(await invoke('status', {}), { installed: true, version: '20.0.50', path: 'C:\\node\\ccusage.ps1', error: null });
    const report = await invoke('usage', { since: '2026-11-17', until: '2026-11-17' });
    assert.equal(report.days[0].agents[0].agent, 'codex');
    assert.equal(report.days[0].metrics.total, 42);
    const quota = await invoke('quota', {});
    assert.equal(quota.planType, 'pro');
    assert.equal(quota.secondary.resetsAt, limits.secondary.resets_at);
    assert.equal(quota.secondary.usedPercent, 25);
    assert.equal(quota.windowStart, limits.secondary.resets_at - 604800);
    assert.equal(quota.estimate.sampledTokens, 1100);
    assert.deepEqual(quota.incompleteIntervals.map(row => [row.fromPercent, row.toPercent, row.tokens, row.incompleteReason]), [
      [21, 22, 110, 'lateStart'],
    ]);
    assert.equal(quota.estimate.intervalCount, 3);
    assert.deepEqual(quota.estimate.intervals.map(row => [row.fromPercent, row.toPercent, row.tokens]), [
      [24, 25, 330], [23, 24, 330], [22, 23, 330],
    ]);
    assert.equal(quota.estimate.intervals[0].endedAt, quota.observedAt);
    assert.equal(quota.estimate.intervals[0].historical, false);
    assert.equal(quota.estimate.tokensPerPercent, 330);
    assert.equal(quota.estimate.confidence, 'medium');
    assert.equal(quota.estimate.estimatedTotalTokens, 33000);
    assert.equal(quota.estimate.estimatedRemainingTokens, 24750);
    assert.equal(quota.estimate.estimatedTotalCostUsd, 60);
    assert.equal(quota.estimate.estimatedRemainingCostUsd, 45);
    assert.equal(commands.find(spec => spec.command.includes('codex daily')).env.CODEX_HOME.includes('token-board-'), true);
    // Direct invoke() skips the response validation performed by the desktop client.
    installed = false;
    assert.equal((await invoke('status', {})).installed, false);
    const args = { action: 'usage', params: { since: null, until: '2026-11-17' } };
    const wire = await root.typertGateway.invokeRpc('tokenBoard/request', { args }, new AbortController().signal, browser);
    assert.equal(wire.ok, false);
    const failure = rpcErrorSchema.parse(JSON.parse(JSON.stringify(wire.error)));
    assert.equal(failure.code, 'token-board/query-failed');
    assert.match(failure.message, /未找到 ccusage/);
    await assert.rejects(invoke('quota', {}, apiOwner), { code: 'token-board/ui-required', details: {} });
    await assert.rejects(invoke('quota', {}, guest), { code: 'remote-access/denied' });
    await assert.rejects(invoke('usage', { since: null, until: "2026-11-17'" }), { code: 'token-board/query-failed' });
    await assert.rejects(invoke('quota', { approved: true }), { code: 'token-board/query-failed' });
    await assert.rejects(root.tokenBoard.request('quota', {}), { code: 'token-board/owner-required', details: {} });
    const service = root.tokenBoard.usage;
    await fiber.dispose();
    assert.equal(service.closed, true);
    assert.equal(root.get('tokenBoard'), undefined);
    assert.throws(() => service.call('status', {}), /正在关闭/);
    console.log(JSON.stringify({ status: 'passed', host: process.versions.node, checks: ['RPC', 'browser-only', 'input validation', 'ccusage report', 'missing ccusage RPC error', 'quota worker and pricing', 'unload'] }));
  } finally {
    await root.fiber.dispose();
    hook.deregister();
    assert.equal(dirname(realpathSync(directory)), realpathSync(resolve(__dirname, '../.scratch/token-board')));
    rmSync(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
