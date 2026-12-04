import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const timezone = 'Asia/Shanghai'
const calendar = new Intl.DateTimeFormat('en-CA', {
  timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
})

function dateString(date) {
  return date.toISOString().slice(0, 10)
}

export function resolveDateRange(expr, now) {
  if (expr && typeof expr === 'object') {
    const { since, until } = expr
    if (since === undefined && until === undefined) throw new Error('请提供 --since 或 --until')
    for (const day of [since, until]) {
      if (day === undefined) continue
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) || dateString(new Date(day)) !== day)
        throw new Error('无效日期，请使用 YYYY-MM-DD')
    }
    if (since > until) throw new Error('--since 不能晚于 --until')
    return { since, until }
  }
  // Convert the Shanghai calendar day to UTC midnight for calendar arithmetic.
  const today = calendar.format(new Date(now))
  const start = new Date(today + 'T00:00:00Z')
  let daysBack = 0
  switch (expr) {
    case 'today': break
    case 'recent-2':
    case 'yesterday': daysBack = 1; break
    case 'this-week': daysBack = (start.getUTCDay() + 6) % 7; break
    case 'this-month': daysBack = start.getUTCDate() - 1; break
    default: {
      const count = /^last-([1-9]\d*)$/.exec(expr)
      if (!count) throw new Error('无效日期范围，请使用 last-N（N 为正整数）或 --help 中的范围')
      daysBack = Number(count[1]) - 1
    }
  }
  start.setUTCDate(start.getUTCDate() - daysBack)
  if (!(start.getUTCFullYear() >= 1)) throw new Error('日期范围过大')
  const since = dateString(start)
  return { since, until: expr === 'yesterday' ? since : today }
}

export function buildUsageCommands({ agents = ['all'], range = 'today', includeCost = false, json = false, now }) {
  const agentList = typeof agents === 'string' ? [agents] : agents
  const names = [...new Set(agentList.flatMap(a => a.split(',')))]
  if (!names.length || names.some(a => !/^[a-z][a-z0-9-]*$/.test(a))) throw new Error('无效 agent 名称')
  if (names.length > 1 && names.includes('all')) throw new Error('all 不能与单个 agent 混用')
  const { since, until } = resolveDateRange(range, now)
  return names.map(agent => {
    const args = agent === 'all' ? ['daily'] : [agent, 'daily']
    if (since) args.push('--since', since)
    if (until) args.push('--until', until)
    args.push('--timezone', timezone)
    if (!includeCost) args.push('--no-cost')
    if (json || names.length > 1) args.push('--json')
    return { agent, command: 'ccusage', args }
  })
}

async function run(command, args) {
  // Windows npm exposes .cmd shims. Only fixed flags, validated names and dates reach cmd.
  const child = process.platform === 'win32'
    ? spawn('cmd.exe', ['/d', '/c', command, ...args], { windowsHide: true })
    : spawn(command, args)
  let stdout = '', stderr = ''
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  return { code, stdout, stderr }
}

async function query({ command, args, agent }) {
  let result = await run(command, args)
  if (process.platform === 'win32' && result.code && (await run('where.exe', [command])).code)
    throw new Error('未安装 ccusage，请运行 npm install -g ccusage')
  let retryLatest = /\bunknown command\b/i.test(result.stderr + '\n' + result.stdout)
  if (agent === 'grok' && !retryLatest) {
    const match = (await run(command, ['--version'])).stdout.match(/\b(\d+)\.(\d+)\.(\d+)\b/)
    retryLatest = match && (+match[1] < 20 || (+match[1] === 20 && +match[2] === 0 && +match[3] < 20))
  }
  if (retryLatest) result = await run('npx', ['--yes', 'ccusage@latest', ...args])
  if (result.code !== 0) throw new Error(result.stderr.trim() || result.stdout.trim() || `ccusage exited ${result.code}`)
  return result.stdout
}

async function main() {
  const { values } = parseArgs({ options: {
    agent: { type: 'string', multiple: true }, range: { type: 'string' },
    since: { type: 'string' }, until: { type: 'string' }, cost: { type: 'boolean' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  } })
  if (values.help) {
    console.log('node scripts/query-usage.mjs [--agent all|codex,kimi] [--cost] [--json]\n' +
      '可重复 --agent。使用 --range today|yesterday|recent-2|last-N|this-week|this-month，或 --since YYYY-MM-DD 和/或 --until YYYY-MM-DD。')
    return
  }
  let range = values.range
  if (values.since !== undefined || values.until !== undefined) {
    if (range !== undefined) throw new Error('--range 与显式日期不能混用')
    range = { since: values.since, until: values.until }
  }
  const commands = buildUsageCommands({ agents: values.agent, range, includeCost: values.cost, json: values.json, now: new Date() })
  if (commands.length === 1) {
    process.stdout.write(await query(commands[0]))
    return
  }
  const reports = []
  const failures = []
  for (const cmd of commands) {
    try {
      reports.push({ agent: cmd.agent, report: JSON.parse(await query(cmd)) })
    } catch (error) {
      failures.push({ agent: cmd.agent, error: error.message })
    }
  }
  if (failures.length) process.exitCode = 1
  const totals = {}
  for (const column of reports.length ? Object.keys(reports[0].report.totals) : []) {
    if (reports.every(({ report }) => Number.isFinite(report.totals[column])))
      totals[column] = reports.reduce((sum, { report }) => sum + report.totals[column], 0)
  }
  const coveredAgents = reports.map(({ agent }) => agent)
  if (values.json) console.log(JSON.stringify(failures.length ? { reports, totals, covered_agents: coveredAgents, failures } : { reports, totals }))
  else {
    for (const { agent, report } of reports) {
      console.log(agent)
      console.table(report.daily)
    }
    for (const { agent, error } of failures) console.error(`查询失败 ${agent} — ${error}`)
    if (reports.length) {
      console.log(failures.length ? `合计（仅含 ${coveredAgents.join(', ')}）` : '合计')
      console.table([totals])
    }
  }
}

// Skills are mounted via directory symlinks, while Node resolves the module URL.
if (process.argv[1] && existsSync(process.argv[1]) && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {
  main().catch(error => {
    console.error(error.code === 'ENOENT' && error.path === 'ccusage' ? '未安装 ccusage，请运行 npm install -g ccusage' : error.message)
    process.exitCode = 1
  })
}
