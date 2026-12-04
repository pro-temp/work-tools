import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildUsageCommands, resolveDateRange } from '../scripts/query-usage.mjs'

const now = new Date('2024-03-31T16:00:00Z') // Monday April 1, Shanghai midnight
const sunday = new Date(now - 1)

test('上海的日界、近 N 日含今天、跨月与本周起点', () => {
  for (const [expr, clock, since, until] of [
    ['today', now, '2024-04-01', '2024-04-01'],
    ['last-1', now, '2024-04-01', '2024-04-01'],
    ['last-7', now, '2024-03-26', '2024-04-01'],
    ['recent-2', now, '2024-03-31', '2024-04-01'],
    ['yesterday', now, '2024-03-31', '2024-03-31'],
    ['this-week', now, '2024-04-01', '2024-04-01'],
    ['this-week', sunday, '2024-03-25', '2024-03-31'],
    ['this-month', sunday, '2024-03-01', '2024-03-31'],
  ]) assert.deepEqual(resolveDateRange(expr, clock), { since, until })
})

test('显式起止、单端范围与错误输入', () => {
  const both = { since: '2024-02-29', until: '2024-03-01' }
  assert.deepEqual(resolveDateRange(both, now), both)
  for (const key of ['since', 'until']) {
    const [{ args }] = buildUsageCommands({ range: { [key]: both[key] }, now })
    assert.deepEqual(args, ['daily', '--' + key, both[key], '--timezone', 'Asia/Shanghai', '--no-cost'])
  }
  for (const expr of ['last-0', 'last--2', 'last-2.5', 'week', {}, { until: '2024-3-1' },
    { since: '2023-02-29' }, { since: '2024-03-02', until: '2024-03-01' }])
    assert.throws(() => resolveDateRange(expr, now))
  for (const agents of [[], 'all,kimi', [''], '-x', 'kimi & date'])
    assert.throws(() => buildUsageCommands({ agents, now }))
})

test('全部、指定 agent 与费用开关', () => {
  const options = ['--since', '2024-04-01', '--until', '2024-04-01', '--timezone', 'Asia/Shanghai']
  assert.deepEqual(buildUsageCommands({ now }), [{ agent: 'all', command: 'ccusage', args: ['daily', ...options, '--no-cost'] }])
  const agents = ['kimi', 'codex']
  assert.deepEqual(buildUsageCommands({ agents, now }), agents.map(agent => ({
    agent, command: 'ccusage', args: [agent, 'daily', ...options, '--no-cost', '--json'],
  })))
  assert.deepEqual(buildUsageCommands({ agents: 'grok', includeCost: true, json: true, now })[0].args,
    ['grok', 'daily', ...options, '--json'])
})

test('CLI 逐个执行，仅汇总共同数值列，Grok 旧版或未知命令使用相同参数重试', t => {
  const dir = mkdtempSync(join(tmpdir(), 'usage mock '))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const mount = join(dir, 'mounted skill')
  symlinkSync(fileURLToPath(new URL('..', import.meta.url)), mount, 'junction')
  const script = join(mount, 'scripts', 'query-usage.mjs')
  const calls = join(dir, 'calls.jsonl')
  const windows = process.platform === 'win32'
  const env = { ...process.env, PATH: windows ? dir + ';' + join(process.env.SystemRoot, 'System32') : dir, CALLS: calls }
  const cli = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true, env })
  const missing = cli('--range', 'today')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /npm install -g ccusage/)
  const unavailable = cli('--agent', 'kimi,codex', '--json')
  assert.equal(unavailable.status, 1)
  const empty = JSON.parse(unavailable.stdout)
  assert.deepEqual(empty.reports, [])
  assert.deepEqual(empty.totals, {})
  assert.deepEqual(empty.covered_agents, [])
  assert.deepEqual(empty.failures.map(f => f.agent), ['kimi', 'codex'])
  assert.ok(empty.failures.every(f => f.error.includes('ccusage')))
  for (const name of ['ccusage', 'npx']) {
    const file = join(dir, name + '.cjs')
    writeFileSync(file, `const args = process.argv.slice(2);
      require('node:fs').appendFileSync(process.env.CALLS, JSON.stringify(['${name}', ...args])+'\\n');
      if (args[0] === '--version') console.log(process.env.VERSION || 'ccusage 20.1.2');
      else if ('${name}' === 'ccusage' && args[0] === (process.env.FAIL_AGENT || 'grok') && process.env.FAILURE) {
        console.error(process.env.FAILURE); process.exitCode = 1;
      } else console.log(JSON.stringify({daily: [], totals: args.includes('kimi')
          ? {totalTokens:2, inputTokens:0, cacheTokens:5} : {totalTokens:3, inputTokens:2}}));`)
    writeFileSync(join(dir, name + (windows ? '.cmd' : '')),
      windows ? `@"${process.execPath}" "%~dp0${name}.cjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${file}" "$@"\n`, { mode: 0o755 })
  }
  const flags = ['--since', '2024-04-01', '--until', '2024-04-02', '--json']
  const result = cli('--agent', 'kimi', '--agent', 'codex', ...flags)
  assert.equal(result.status, 0, result.stderr || result.stdout)
  const { reports, totals } = JSON.parse(result.stdout)
  assert.deepEqual(reports.map(r => r.agent), ['kimi', 'codex'])
  assert.deepEqual(totals, { totalTokens: 5, inputTokens: 2 })
  for (const [version, failure] of [['20.0.19', ''], ['20.0.20', 'Unknown command grok']]) {
    writeFileSync(calls, '')
    env.VERSION = version
    env.FAILURE = failure
    const result = cli('--agent', 'grok', ...flags)
    assert.equal(result.status, 0, result.stderr)
    const invocations = readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    const original = invocations.find(args => args[0] === 'ccusage' && args[1] === 'grok')
    assert.deepEqual(invocations.at(-1), ['npx', '--yes', 'ccusage@latest', ...original.slice(1)])
  }
  env.FAILURE = 'permission denied'
  const failed = cli('--agent', 'grok', ...flags)
  assert.equal(failed.status, 1)
  assert.match(failed.stderr, /permission denied/)
  env.FAIL_AGENT = 'codex'
  env.FAILURE = 'UNKNOWN COMMAND codex'
  writeFileSync(calls, '')
  const upgraded = cli('--agent', 'codex', ...flags)
  assert.equal(upgraded.status, 0, upgraded.stderr)
  const [original, retry] = readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(retry, ['npx', '--yes', 'ccusage@latest', ...original.slice(1)])
  env.FAILURE = 'permission denied'
  const batch = cli('--agent', 'kimi,codex', ...flags)
  assert.equal(batch.status, 1)
  const partial = JSON.parse(batch.stdout)
  assert.deepEqual(partial.reports.map(r => r.agent), ['kimi'])
  assert.deepEqual(partial.covered_agents, ['kimi'])
  assert.deepEqual(partial.totals, { totalTokens: 2, inputTokens: 0, cacheTokens: 5 })
  assert.deepEqual(partial.failures, [{ agent: 'codex', error: 'permission denied' }])
  const table = cli('--agent', 'kimi,codex')
  assert.equal(table.status, 1)
  assert.match(table.stdout, /^kimi\r?\n/)
  assert.match(table.stdout, /合计（仅含 kimi）/)
  assert.match(table.stderr, /codex.*permission denied/)
  assert.equal(cli('--range', 'today', ...flags).status, 1)
})
