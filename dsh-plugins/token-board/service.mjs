import { dirname } from 'node:path';
import { Worker } from 'node:worker_threads';
import { applyEstimate, sessionsDirectory } from './codex-quota.mjs';
import { applyWindowReport, createWorkspace, writeWindowSample } from './pricing.mjs';

const NOT_INSTALLED = 127;
const STDOUT_LIMIT = 32 * 1024 * 1024;
const STATUS_TIMEOUT = 15_000;
const QUERY_TIMEOUT = 120_000;
const UPGRADE_TIMEOUT = 600_000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ACTIONS = { status: [], usage: ['since', 'until'], quota: [], upgrade: [] };

function validDate(value) {
  if (typeof value !== 'string' || !DATE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// RPC parameters are untrusted: exact keys, calendar dates and an ordered range.
export function validateQuery(action, params) {
  if (!Object.hasOwn(ACTIONS, action)) throw new Error('Unsupported query');
  if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid query parameters');
  const keys = ACTIONS[action];
  if (Object.keys(params).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(params, key))) throw new Error('Unexpected query parameters');
  if (action !== 'usage') return;
  if (!validDate(params.until)) throw new Error('结束日期格式无效');
  if (params.since !== null && !validDate(params.since)) throw new Error('开始日期格式无效');
  if (params.since !== null && params.since > params.until) throw new Error('开始日期不能晚于结束日期');
}

const quote = value => `'${value.replaceAll("'", "''")}'`;
const tail = (text, length) => [...text.trim()].slice(-length).join('');

function tokenClasses(row) {
  const tokens = field => {
    const value = row[field];
    if (!Number.isSafeInteger(value) || value < 0) throw new Error('ccusage 返回了无效的 Token 数值');
    return value;
  };
  return { input: tokens('inputTokens'), output: tokens('outputTokens'), cacheRead: tokens('cacheReadTokens'), cacheCreation: tokens('cacheCreationTokens'), total: row.totalTokens === undefined ? null : tokens('totalTokens') };
}

function amount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) throw new Error('ccusage 返回了无效的金额');
  return value;
}

// Model rows carry `cost` and no total; Token Pulse sums their four token classes.
function modelMetrics(model) {
  if (typeof model?.modelName !== 'string') throw new Error('ccusage 返回了无效的模型名称');
  if (model.missingPricing !== undefined && typeof model.missingPricing !== 'boolean') throw new Error('ccusage 返回了无效的未定价标记');
  const { input, output, cacheRead, cacheCreation } = tokenClasses(model);
  return { name: model.modelName, input, output, cacheRead, cacheCreation, total: input + output + cacheRead + cacheCreation, cost: amount(model.cost), incomplete: model.missingPricing === true };
}

// Day and agent rows: tokens without a model breakdown cannot be priced.
function modelTable(row) {
  if (!Array.isArray(row.modelBreakdowns)) throw new Error('ccusage 返回的数据缺少模型用量');
  const models = row.modelBreakdowns.map(modelMetrics);
  const classes = tokenClasses(row);
  if (classes.total === null) throw new Error('ccusage 返回了无效的 Token 数值');
  const incomplete = (classes.total > 0 && models.length === 0) || models.some(model => model.incomplete);
  return { models, metrics: { ...classes, cost: amount(row.totalCost), incomplete } };
}

// External JSON is reduced once to the fields the page renders; filters run on this shape.
export function normalizeUsageReport(report) {
  if (report === null || typeof report !== 'object' || !Array.isArray(report.daily) || report.totals === null || typeof report.totals !== 'object') {
    throw new Error('ccusage 返回的数据缺少 daily 或 totals 字段');
  }
  return report.daily.map(day => {
    if (!validDate(day?.period) || !Array.isArray(day.agents)) throw new Error('ccusage 返回了无效的每日用量');
    const all = modelTable(day);
    const agents = day.agents.map(agent => {
      if (typeof agent?.agent !== 'string' || agent.agent === '') throw new Error('ccusage 返回了无效的来源');
      return { agent: agent.agent, ...modelTable(agent) };
    });
    all.metrics.incomplete ||= agents.some(agent => agent.metrics.incomplete);
    return { date: day.period, ...all, agents };
  });
}

function parseStatus(result) {
  if (result.exitCode === NOT_INSTALLED) return { installed: false, version: null, path: null, error: null };
  const [path = '', ...rest] = result.stdout.text.trim().split(/\r?\n/);
  if (result.timedOut) return { installed: true, version: null, path, error: `ccusage 执行超过 ${STATUS_TIMEOUT / 1000} 秒，已终止` };
  if (result.exitCode !== 0) return { installed: true, version: null, path, error: `ccusage 返回了错误：${tail(result.stderr.text, 800)}` };
  const version = rest.join('\n').trim().replace(/^ccusage /, '');
  return { installed: true, version: version === '' ? null : version, path, error: version === '' ? '无法读取 ccusage 版本' : null };
}

// One short-lived Worker per scan keeps JSONL parsing off the Host event loop.
export function runQuotaWorker(workerData, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./quota-worker.mjs', import.meta.url), { workerData, execArgv: [] });
    let settled = false;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      void worker.terminate();
      callback(value);
    };
    const abort = () => finish(reject, new Error('Token 统计正在关闭'));
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', message => (message.ok ? finish(resolve, message.result) : finish(reject, new Error(message.message))));
    worker.once('error', error => finish(reject, error));
    worker.once('exit', code => finish(reject, new Error(`Codex 额度统计意外退出（${code}）`)));
    if (signal.aborted) abort();
  });
}

export class TokenPulseService {
  constructor(ctx, config, runScan = runQuotaWorker) {
    this.ctx = ctx;
    this.codexHome = config.codexHome;
    this.runScan = runScan;
    this.closed = false;
    this.abort = new AbortController();
    this.queue = Promise.resolve();
    this.pending = new Map();
  }

  call(action, params) {
    validateQuery(action, params);
    if (this.closed) throw new Error('Token 统计正在关闭');
    const key = JSON.stringify([action, params]);
    if (this.pending.has(key)) return this.pending.get(key);
    // ccusage, npm and the log scan never run concurrently; queued work does not start after close.
    const task = this.queue.then(() => {
      if (this.closed) throw new Error('Token 统计正在关闭');
      return this[action](params);
    });
    this.queue = task.catch(() => {});
    const pending = task.finally(() => this.pending.delete(key));
    this.pending.set(key, pending);
    return pending;
  }

  async shell(command, { timeoutMs, env, sandboxPolicy, abortable = true }) {
    if (abortable && this.closed) throw new Error('Token 统计正在关闭');
    const execution = await this.ctx.shell.execute(this.ctx.shell.resolve({
      command, timeoutMs, onExpiry: 'kill', stdoutMaxBytes: STDOUT_LIMIT, env, sandboxPolicy,
      ...(abortable ? { signal: this.abort.signal } : {}),
    }));
    const result = await execution.result();
    if (result.aborted) throw new Error('Token 统计正在关闭');
    return result;
  }

  async ccusage(args, { timeoutMs = QUERY_TIMEOUT, env } = {}) {
    const result = await this.shell(
      `if ($null -eq (Get-Command ccusage -ErrorAction SilentlyContinue)) { exit ${NOT_INSTALLED} }\nccusage ${args.join(' ')}\nexit $LASTEXITCODE`,
      { timeoutMs, env },
    );
    if (result.exitCode === NOT_INSTALLED) throw Object.assign(new Error('未找到 ccusage，请在设置中一键安装后重试'), { code: 'not-installed' });
    if (result.timedOut) throw new Error(`ccusage 执行超过 ${timeoutMs / 1000} 秒，已终止`);
    if (result.exitCode !== 0) {
      // Sandboxing executors report denials as a result fact; local executors omit `sandbox`.
      if (result.sandbox?.denied) throw new Error(`ccusage 被 DSH 沙箱（${result.sandbox.mode}）拒绝访问：${tail(result.stderr.text, 400)}`);
      const detail = tail(result.stderr.text, 1600);
      throw new Error(detail === '' ? 'ccusage 查询失败，未返回错误详情' : `ccusage 查询失败：${detail}`);
    }
    if (result.stdout.truncated) throw new Error('ccusage 输出超过上限，已停止解析');
    try { return JSON.parse(result.stdout.text); }
    catch { throw new Error('ccusage 返回了无效 JSON'); }
  }

  get codexEnv() {
    return this.codexHome === '' ? undefined : { CODEX_HOME: this.codexHome };
  }

  async status() {
    const command = `$command = Get-Command ccusage -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $command) { exit ${NOT_INSTALLED} }
[Console]::Out.WriteLine($command.Source)
ccusage --version
exit $LASTEXITCODE`;
    return parseStatus(await this.shell(command, { timeoutMs: STATUS_TIMEOUT }));
  }

  async usage({ since, until }) {
    const workspace = await createWorkspace();
    try {
      const started = Date.now();
      const args = ['daily', '--json', '--by-agent', '--offline', ...(since === null ? [] : ['--since', since]), '--until', until, '--config', quote(workspace.config)];
      const days = normalizeUsageReport(await this.ccusage(args, { env: this.codexEnv }));
      return { days, durationMs: Date.now() - started };
    } finally {
      await workspace.dispose();
    }
  }

  async quota() {
    const scan = await this.runScan({ codexHome: this.codexHome, nowUnix: Math.floor(Date.now() / 1000) }, this.abort.signal);
    if (scan === null) return null;
    if (scan.sample === null) return scan.snapshot;
    let pricing = { costUsd: null, unpricedTokens: 0, unpricedModels: [] };
    let pricingError = null;
    if (scan.sample.usage.total_tokens > 0) {
      try { pricing = await this.priceWindow(scan.sample); }
      catch (error) {
        if (this.closed) throw error;
        pricing = { costUsd: null, unpricedTokens: scan.sample.usage.total_tokens, unpricedModels: [] };
        pricingError = error.message;
      }
    }
    return applyEstimate({ ...scan.snapshot, pricingError }, scan.sample, pricing);
  }

  async priceWindow(sample) {
    const workspace = await createWorkspace();
    try {
      await writeWindowSample(workspace, sample.pricingEvents, dirname(sessionsDirectory(this.codexHome)));
      let report;
      try {
        report = await this.ccusage(['codex', 'daily', '--json', '--offline', '--config', quote(workspace.config)], { env: { CODEX_HOME: workspace.root } });
      } catch (error) {
        if (this.closed || error.code === 'not-installed') throw error;
        throw new Error(`系统 ccusage 周期计价失败，请检查安装版本后手动刷新（${tail(error.message, 200)}）`);
      }
      return applyWindowReport(sample.usage, report);
    } finally {
      await workspace.dispose();
    }
  }

  // The only command that changes the machine: the user's explicit install/upgrade click.
  // The npm global prefix is outside every workspace, so this call alone runs unconfined.
  async upgrade() {
    const policy = this.ctx.get('sandboxPolicy');
    const result = await this.shell(
      `if ($null -eq (Get-Command npm -ErrorAction SilentlyContinue)) { exit ${NOT_INSTALLED} }\nnpm install --global ccusage@latest --no-audit --no-fund\nexit $LASTEXITCODE`,
      { timeoutMs: UPGRADE_TIMEOUT, sandboxPolicy: policy?.resolve({ mode: 'danger-full-access' }), abortable: false },
    );
    if (result.exitCode === NOT_INSTALLED) throw new Error('未找到 npm，请先安装 Node.js 后重试');
    if (result.timedOut) throw new Error(`npm 执行超过 ${UPGRADE_TIMEOUT / 1000} 秒，已终止`);
    if (result.exitCode !== 0) {
      const detail = tail(result.stderr.text, 2000);
      throw new Error(detail === '' ? 'npm 未能安装 ccusage，且没有返回错误详情' : `升级失败：${detail}`);
    }
    const status = await this.status();
    if (status.version === null) throw new Error('npm 已执行完成，但仍无法读取 ccusage 版本');
    return { status, output: tail(result.stdout.text, 1000) };
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    // Queries are aborted; an npm upgrade is allowed to finish rather than leave a half-written install.
    await Promise.allSettled(this.pending.values());
  }
}
