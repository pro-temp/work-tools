import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { buildRows, parseNetstat, parseProcesses, processScript } from './scan.mjs';

const system32 = join(process.env.SystemRoot, 'System32');
export const programs = {
  netstat: join(system32, 'netstat.exe'),
  powershell: join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  taskkill: join(system32, 'taskkill.exe'),
};
export const MAX_BATCH_SIZE = 32;

function parameterKeys(params) {
  if (params === null || typeof params !== 'object' || Array.isArray(params)) throw new Error('Invalid request parameters');
  return Object.keys(params);
}

function validateTarget(params) {
  const keys = parameterKeys(params);
  if (keys.length !== 3 || !['port', 'pid', 'createdAt'].every(key => keys.includes(key))) throw new Error('Expected port, pid and createdAt');
  if (!Number.isInteger(params.port) || params.port < 1 || params.port > 65535) throw new Error('Invalid port');
  if (!Number.isInteger(params.pid) || params.pid <= 0) throw new Error('Invalid PID');
  if (typeof params.createdAt !== 'string' || params.createdAt === '') throw new Error('Invalid process start time');
}

export function validateRequest(action, params) {
  if (action === 'kill') return validateTarget(params);
  const keys = parameterKeys(params);
  if (action === 'list') {
    if (keys.length > 0) throw new Error('Unexpected request parameter');
    return;
  }
  if (action !== 'killBatch') throw new Error('Unsupported request');
  if (keys.length !== 1 || keys[0] !== 'targets') throw new Error('Expected targets');
  if (!Array.isArray(params.targets) || params.targets.length === 0 || params.targets.length > MAX_BATCH_SIZE) {
    throw new Error(`Expected 1 to ${MAX_BATCH_SIZE} targets`);
  }
  for (const target of params.targets) validateTarget(target);
}

// Runs system tools by argv through the official subprocess service; nothing passes through a shell.
export function subprocessRunner(subprocess) {
  return async (file, args, timeoutMs, signal) => {
    const limit = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const handle = subprocess.spawn({
      argv: [file, ...args], cwd: process.env.SystemRoot, graceMs: 2000, signal: limit,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 4 * 1024 * 1024 }, stderr: 'ignore' },
    });
    const { exitCode } = await handle.done;
    limit.throwIfAborted();
    const output = handle.collected.stdout.readFrom(0);
    if (output.lossy) throw new Error('Command output exceeded the collection limit');
    return { exitCode, stdout: output.text };
  };
}

export class PortMonitorService {
  constructor(run, { hostPids, refreshSeconds, settleMs = 1000 }) {
    this.run = run;
    this.hostPids = hostPids;
    this.refreshSeconds = refreshSeconds;
    this.settleMs = settleMs;
    this.processes = new Map();
    this.scanning = null;
    this.inflight = new Set();
    this.abort = new AbortController();
    this.closed = false;
  }

  call(action, params) {
    validateRequest(action, params);
    if (this.closed) throw new Error('Port monitor is closing');
    let work;
    if (action === 'list') work = this.scan().then(rows => this.snapshot(rows));
    else if (action === 'kill') work = this.kill(params);
    else work = this.killBatch(params.targets);
    this.inflight.add(work);
    work.then(() => this.inflight.delete(work), () => this.inflight.delete(work));
    return work;
  }

  snapshot(rows) {
    return { scannedAt: Date.now(), refreshSeconds: this.refreshSeconds, rows };
  }

  // Concurrent list requests share one scan; a kill runs its own scans so none of its reads predate the click.
  scan() {
    this.scanning ??= this.collect().finally(() => { this.scanning = null; });
    return this.scanning;
  }

  async collect(freshPids = new Set()) {
    const netstat = await this.run(programs.netstat, ['-ano'], 15000, this.abort.signal);
    if (netstat.exitCode !== 0) throw new Error(`netstat exited with code ${netstat.exitCode}`);
    const listeners = parseNetstat(netstat.stdout);
    const pids = new Set(listeners.map(listener => listener.pid));
    // Each scan owns its identities, even if another request finishes a CIM query in the meantime.
    const processes = new Map();
    const missing = [];
    for (const pid of pids) {
      if (freshPids.has(pid) || !this.processes.has(pid)) missing.push(pid);
      else processes.set(pid, this.processes.get(pid));
    }
    if (missing.length > 0) {
      const query = await this.run(programs.powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(processScript(missing), 'utf16le').toString('base64')], 30000, this.abort.signal);
      if (query.exitCode !== 0) throw new Error(`The process query exited with code ${query.exitCode}`);
      const found = new Map(parseProcesses(query.stdout).map(info => [info.pid, info]));
      // A listener can exit between netstat and CIM; its identity is unknown in this snapshot.
      for (const pid of missing) processes.set(pid, found.get(pid) ?? null);
    }
    this.processes = processes;
    return buildRows(listeners, processes, this.hostPids);
  }

  async kill(target) {
    const { results } = await this.terminate('kill', [target]);
    return results[0];
  }

  async killBatch(targets) {
    const { results, rows } = await this.terminate('killBatch', targets);
    return {
      results: results.map((result, i) => {
        if (result.status === 'killed') {
          return { ...targets[i], status: 'killed', exitCode: result.exitCode, remainingListeners: result.rows };
        }
        return { ...targets[i], ...result };
      }),
      snapshot: this.snapshot(rows),
    };
  }

  async terminate(action, targets) {
    const before = await this.collect(new Set(targets.map(target => target.pid)));
    const byPort = Map.groupBy(before, row => row.port);
    const pids = new Set();
    const checks = targets.map(({ port, pid, createdAt }) => {
      const row = byPort.get(port)?.find(holder => holder.pid === pid);
      if (row === undefined) return { status: 'gone' };
      if (row.createdAt !== createdAt) return { status: 'changed', row };
      if (row.blocked !== null) return { status: 'protected', row };
      pids.add(pid);
      return null;
    });
    if (pids.size === 0) return { results: checks, rows: before };

    const commands = new Map(await Promise.all([...pids].map(async pid => {
      try {
        const { exitCode } = await this.run(programs.taskkill, ['/PID', String(pid), '/T', '/F'], 15000, this.abort.signal);
        return [pid, { exitCode }];
      } catch (error) {
        if (action === 'kill') throw error;
        return [pid, { error: error.message }];
      }
    })));
    await delay(this.settleMs, undefined, { signal: this.abort.signal });
    // The batch snapshot also reconciles checked rows, so refresh identities for surviving targets.
    const after = action === 'killBatch' ? await this.collect(pids) : await this.collect();
    const afterByPort = Map.groupBy(after, row => row.port);
    const results = checks.map((check, i) => {
      if (check !== null) return check;
      const { port, pid } = targets[i];
      const command = commands.get(pid);
      const rows = afterByPort.get(port) ?? [];
      if ('error' in command) return { status: 'failed', error: command.error, rows };
      const { exitCode } = command;
      if (rows.some(row => row.pid === pid)) return { status: 'failed', exitCode, rows };
      const holders = byPort.get(port);
      const newcomers = rows.filter(row => !holders.some(holder => holder.pid === row.pid));
      if (newcomers.length > 0) return { status: 'restarted', exitCode, rows: newcomers };
      return { status: 'killed', exitCode, rows };
    });
    return { results, rows: after };
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    await Promise.allSettled(this.inflight);
  }
}
