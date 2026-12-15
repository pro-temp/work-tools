import assert from 'node:assert/strict';
import test from 'node:test';
import { applyWindowReport, MISSING_MODEL, parseToml, sanitizeSpeedConfig, windowSampleJsonl } from '../pricing.mjs';
import { usage } from './helpers.mjs';

test('the speed config keeps only profile and service tier routing', () => {
  const text = "profile='active'\nservice_tier='priority'\ninstructions='secret'\napi_key='secret'\n[profiles.active]\nservice_tier='flex'\nmodel='unused'\n[profiles.\"odd name\"]\nmodel='x'\n";
  const sanitized = sanitizeSpeedConfig(text);
  assert.ok(!sanitized.includes('secret') && !sanitized.includes('model'));
  assert.deepEqual(JSON.parse(JSON.stringify(parseToml(sanitized))), { profile: 'active', service_tier: 'priority', profiles: { active: { service_tier: 'flex' }, 'odd name': {} } });
});

test('assignments inside multi-line strings, arrays and inline tables are not config', () => {
  const text = [
    'instructions = """',
    "service_tier='priority'",
    'profile = "fake"',
    '"""',
    "notes = '''",
    "service_tier = 'fast'",
    "'''",
    'list = [',
    '  "service_tier = \'x\'", # comment',
    '  1,',
    ']',
    'mcp = { command = "service_tier", args = ["a", "b"] }',
    '[model_providers.local]',
    'service_tier = "ignored"',
  ].join('\n');
  assert.equal(sanitizeSpeedConfig(text), '');
  assert.equal(sanitizeSpeedConfig('service_tier = "flex" # trailing\n'), 'service_tier = "flex"\n');
  assert.equal(sanitizeSpeedConfig('profiles.fast.service_tier = "priority"\n'), '[profiles.fast]\nservice_tier = "priority"\n');
});

test('invalid TOML or mistyped routing fields make pricing unavailable', () => {
  assert.throws(() => sanitizeSpeedConfig('service_tier = "open'), /格式无效/);
  assert.throws(() => sanitizeSpeedConfig('service_tier = 3\n'), /格式无效/);
  assert.throws(() => sanitizeSpeedConfig('profiles = "x"\n'), /格式无效/);
  assert.throws(() => sanitizeSpeedConfig('a = 1\na = 2\n'), /格式无效/);
});

test('the window sample writes cumulative counters and never inherits a missing model', () => {
  const lines = windowSampleJsonl([
    { timestamp: '2026-11-13T01:00:00Z', model: 'gpt-6.1-sol', serviceTier: 'priority', usage: usage(100, 10) },
    { timestamp: '2026-11-13T01:01:00Z', model: null, serviceTier: null, usage: usage(200, 20) },
    { timestamp: '2026-11-13T01:02:00Z', model: 'x', serviceTier: null, usage: usage(0, 0) },
  ]).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(lines.length, 7);
  assert.equal(lines[0].payload.model_provider, 'openai');
  assert.equal(lines[2].payload.thread_settings.service_tier, 'priority');
  assert.equal(lines[4].payload.model, MISSING_MODEL);
  assert.equal(lines[5].payload.thread_settings.service_tier, 'unknown');
  assert.equal(lines[6].payload.info.total_token_usage.total_tokens, 330);
  assert.deepEqual(lines[6].payload.info.last_token_usage, usage(200, 20));
});

test('the CLI amount is accepted only when every token class matches the sample', () => {
  const sample = usage(1000, 50, { cached: 800 });
  const report = {
    totals: { inputTokens: 200, cacheReadTokens: 800, cacheCreationTokens: 0, outputTokens: 50, totalTokens: 1050, costUSD: 0 },
    daily: [{ models: { model: { totalTokens: 1050, missingPricing: false } } }],
  };
  assert.deepEqual(applyWindowReport(sample, report), { costUsd: 0, unpricedTokens: 0, unpricedModels: [] });
  report.daily[0].models.model.missingPricing = true;
  assert.deepEqual(applyWindowReport(sample, report), { costUsd: null, unpricedTokens: 1050, unpricedModels: ['model'] });
  report.totals.cacheReadTokens = 801;
  assert.throws(() => applyWindowReport(sample, report), /不一致/);
});
