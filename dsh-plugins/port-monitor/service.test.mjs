import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_BATCH_SIZE, PortMonitorService, programs, validateRequest } from './service.mjs';

const created = '2026-11-17T06:00:00.0000000Z';

// Simulates netstat, the CIM process query and taskkill over a mutable process table.
function machine({ listeners, processes, onKill = () => {} }) {
  const state = { listeners, processes, calls: [] };
  state.run = async (file, args) => {
    if (file === programs.netstat) {
      state.calls.push('netstat');
      const lines = state.listeners.map(({ port, address, pid }) => address.includes(':')
        ? `  TCP    [${address}]:${port}   [::]:0   LISTENING   ${pid}`
        : `  TCP    ${address}:${port}   0.0.0.0:0   LISTENING   ${pid}`);
      return { exitCode: 0, stdout: ['', '  Proto  Local Address  Foreign Address  State  PID', ...lines].join('\r\n') };
    }
    if (file === programs.powershell) {
      const pids = [...Buffer.from(args.at(-1), 'base64').toString('utf16le').matchAll(/ProcessId=(\d+)/g)].map(match => Number(match[1]));
      state.calls.push('query:' + pids.join(','));
      return { exitCode: 0, stdout: JSON.stringify(pids.filter(pid => state.processes.has(pid)).map(pid => state.processes.get(pid))) };
    }
    assert.equal(file, programs.taskkill);
    state.calls.push('taskkill:' + args.join(' '));
    onKill(state, Number(args[1]));
    return { exitCode: 0, stdout: '' };
  };
  return state;
}

const proc = (pid, name = 'node.exe', extra = {}) => [pid, { pid, name, parentPid: 1, sessionId: 1, createdAt: created, command: name + ' server.js', ...extra }];
const service = (state, hostPids = new Set()) => new PortMonitorService(state.run, { hostPids, refreshSeconds: 5, settleMs: 0 });
const target = { port: 5173, pid: 100, createdAt: created };

test('requests are validated once at the boundary', () => {
  validateRequest('list', {});
  validateRequest('kill', target);
  for (const [action, params] of [
    ['list', { all: true }], ['list', null], ['list', []], ['scan', {}],
    ['kill', { port: 5173, pid: 100 }], ['kill', { ...target, approved: true }], ['kill', { ...target, port: 0 }],
    ['kill', { ...target, port: 65536 }], ['kill', { ...target, port: 1.5 }], ['kill', { ...target, pid: 0 }],
    ['kill', { ...target, pid: '100' }], ['kill', { ...target, createdAt: '' }],
  ]) assert.throws(() => validateRequest(action, params), undefined, JSON.stringify([action, params]));
});

test('killBatch validates the whole bounded list before starting a scan', () => {
  const state = machine({ listeners: [], processes: new Map() });
  const monitor = service(state);
  validateRequest('killBatch', { targets: Array(MAX_BATCH_SIZE).fill(target) });
  for (const params of [
    null, [], {}, { targets: [] }, { targets: Array(MAX_BATCH_SIZE + 1).fill(target) },
    { targets: target }, { targets: [target], approved: true },
    ...[null, [], '100', {}, { ...target, extra: 0 }, { pid: 100, port: 1 },
      { ...target, port: '5173' }, { ...target, port: 65536 }, { ...target, pid: -1 },
      { ...target, pid: 1.5 }, { ...target, createdAt: 123 }, { ...target, createdAt: '' },
    ].map(invalid => ({ targets: [target, invalid] })),
  ]) assert.throws(() => monitor.call('killBatch', params));
  assert.deepEqual(state.calls, []);
});

test('list caches process details by PID and evicts PIDs that stopped listening', async () => {
  const state = machine({ listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }], processes: new Map([proc(100), proc(101)]) });
  const monitor = service(state);
  const first = await monitor.call('list', {});
  assert.equal(first.refreshSeconds, 5);
  assert.equal(typeof first.scannedAt, 'number');
  assert.deepEqual(first.rows.map(row => [row.port, row.pid, row.name, row.blocked]), [[5173, 100, 'node.exe', null]]);
  await monitor.call('list', {});
  state.listeners = [{ port: 5174, address: '::1', pid: 101 }];
  await monitor.call('list', {});
  state.listeners = [{ port: 5173, address: '127.0.0.1', pid: 100 }];
  await monitor.call('list', {});
  assert.deepEqual(state.calls, ['netstat', 'query:100', 'netstat', 'netstat', 'query:101', 'netstat', 'query:100']);
});

test('concurrent list requests share one scan, and a process that exits before the query is listed as unknown', async () => {
  const state = machine({ listeners: [{ port: 9000, address: '0.0.0.0', pid: 700 }], processes: new Map() });
  const monitor = service(state);
  const [a, b] = await Promise.all([monitor.call('list', {}), monitor.call('list', {})]);
  assert.equal(a.rows, b.rows);
  assert.deepEqual(state.calls, ['netstat', 'query:700']);
  assert.deepEqual([a.rows[0].name, a.rows[0].blocked], [null, 'unknown']);
});

test('kill force-ends the process tree and confirms the port is free', async () => {
  const state = machine({
    listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }, { port: 5173, address: '::1', pid: 100 }],
    processes: new Map([proc(100)]),
    onKill(current, pid) { current.listeners = current.listeners.filter(item => item.pid !== pid); },
  });
  const monitor = service(state);
  await monitor.call('list', {});
  assert.deepEqual(await monitor.call('kill', target), { status: 'killed', exitCode: 0, rows: [] });
  assert.deepEqual(state.calls, ['netstat', 'query:100', 'netstat', 'query:100', 'taskkill:/PID 100 /T /F', 'netstat']);
});

test('kill re-reads the PID identity instead of trusting the cache', async () => {
  const state = machine({ listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }], processes: new Map([proc(100)]) });
  const monitor = service(state);
  await monitor.call('list', {});
  // The PID was reused by another process after the list was shown.
  state.processes = new Map([proc(100, 'node.exe', { createdAt: '2026-11-17T07:00:00.0000000Z' })]);
  const result = await monitor.call('kill', target);
  assert.equal(result.status, 'changed');
  assert.equal(result.row.createdAt, '2026-11-17T07:00:00.0000000Z');
  assert.ok(!state.calls.some(call => call.startsWith('taskkill')));
});

test('kill refuses gone, protected and system processes without running taskkill', async () => {
  const state = machine({
    listeners: [{ port: 6185, address: '127.0.0.1', pid: 300 }, { port: 3306, address: '0.0.0.0', pid: 400 }, { port: 8080, address: '0.0.0.0', pid: 500 }],
    processes: new Map([proc(300, 'DeepSeek Harness.exe'), proc(400, 'mysqld.exe', { sessionId: 0 }), proc(500, 'com.docker.backend.exe')]),
  });
  const monitor = service(state, new Set([300]));
  assert.deepEqual(await monitor.call('kill', target), { status: 'gone' });
  assert.equal((await monitor.call('kill', { port: 6185, pid: 300, createdAt: created })).row.blocked, 'host');
  assert.equal((await monitor.call('kill', { port: 3306, pid: 400, createdAt: created })).row.blocked, 'system');
  const forwarder = await monitor.call('kill', { port: 8080, pid: 500, createdAt: created });
  assert.deepEqual([forwarder.status, forwarder.row.blocked], ['protected', 'forwarder']);
  assert.ok(!state.calls.some(call => call.startsWith('taskkill')));
});

test('kill reports a restarted listener and a process that survived', async () => {
  const restarted = machine({
    listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }],
    processes: new Map([proc(100), proc(101)]),
    onKill(current) { current.listeners = [{ port: 5173, address: '127.0.0.1', pid: 101 }]; },
  });
  const first = await service(restarted).call('kill', target);
  assert.deepEqual([first.status, first.rows.map(row => row.pid)], ['restarted', [101]]);
  const survived = machine({ listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }], processes: new Map([proc(100)]) });
  const second = await service(survived).call('kill', target);
  assert.deepEqual([second.status, second.rows.map(row => row.pid)], ['failed', [100]]);
});

test('kill does not mistake a process already sharing the port for a restart', async () => {
  const state = machine({
    listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }, { port: 5173, address: '::1', pid: 102 }],
    processes: new Map([proc(100), proc(102)]),
    onKill(current, pid) { current.listeners = current.listeners.filter(item => item.pid !== pid); },
  });
  const result = await service(state).call('kill', target);
  assert.deepEqual([result.status, result.rows.map(row => row.pid)], ['killed', [102]]);
});

test('killBatch verifies once, ends each eligible PID once and reports every requested listener in order', async () => {
  const listener = (port, pid, address = '127.0.0.1') => ({ port, pid, address });
  const state = machine({
    listeners: [listener(5173, 100), listener(5174, 100), listener(5173, 110, '::1'),
      listener(5200, 200), listener(5300, 300), listener(5400, 400), listener(5500, 500), listener(5600, 600)],
    processes: new Map([100, 110, 200, 300, 400, 500, 600, 601].map(pid => proc(pid))),
    onKill(current, pid) {
      if (pid === 500) throw new Error('command timed out');
      if (pid === 400) return;
      current.listeners = current.listeners.filter(row => row.pid !== pid);
      if (pid === 600) current.listeners.push(listener(5600, 601));
    },
  });
  const monitor = service(state);
  await monitor.call('list', {});
  state.calls.length = 0;
  state.processes.set(...proc(200, 'wslrelay.exe'));
  state.processes.set(...proc(300, 'node.exe', { createdAt: '2026-11-17T07:00:00.0000000Z' }));
  const targets = [[5173, 100], [5200, 200], [5175, 100], [5300, 300], [5400, 400],
    [5500, 500], [5174, 100], [5600, 600], [5173, 100]].map(([port, pid]) => ({ port, pid, createdAt: created }));
  const { results, snapshot } = await monitor.call('killBatch', { targets });
  assert.deepEqual(results.map(({ port, pid, createdAt }) => ({ port, pid, createdAt })), targets);
  assert.deepEqual(results.map(r => r.status), ['killed', 'protected', 'gone', 'changed', 'failed', 'failed', 'killed', 'restarted', 'killed']);
  assert.deepEqual(results[0].remainingListeners.map(row => row.pid), [110]);
  assert.equal(results[1].row.blocked, 'forwarder');
  assert.equal(results[3].row.createdAt, state.processes.get(300).createdAt);
  assert.deepEqual([results[4].exitCode, results[4].rows[0].pid], [0, 400]);
  assert.equal(results[5].error, 'command timed out');
  assert.deepEqual(results[6].remainingListeners, []);
  assert.deepEqual(results[7].rows.map(row => row.pid), [601]);
  assert.deepEqual(results[8], results[0]);
  assert.deepEqual(snapshot.rows.map(row => row.pid), [110, 200, 300, 400, 500, 601]);
  assert.equal(snapshot.refreshSeconds, 5);
  assert.deepEqual(state.calls, ['netstat', 'query:100,200,300,400,500,600', 'taskkill:/PID 100 /T /F',
    'taskkill:/PID 400 /T /F', 'taskkill:/PID 500 /T /F', 'taskkill:/PID 600 /T /F', 'netstat', 'query:400,500,601']);
});

test('a wholly skipped batch returns its verification snapshot without waiting or rescanning', async () => {
  const state = machine({ listeners: [], processes: new Map() });
  const { results, snapshot } = await service(state).call('killBatch', { targets: [target] });
  assert.deepEqual(results, [{ ...target, status: 'gone' }]);
  assert.deepEqual(snapshot.rows, []);
  assert.deepEqual(state.calls, ['netstat']);
});

test('a surviving PID keeps the single kill result and gets a fresh identity for batch selection', async () => {
  for (const action of ['kill', 'killBatch']) {
    const state = machine({
      listeners: [{ port: target.port, address: '::1', pid: target.pid }], processes: new Map([proc(target.pid)]),
      onKill(current, pid) { current.processes.delete(pid); },
    });
    const result = await service(state).call(action, action === 'kill' ? target : { targets: [target] });
    const item = action === 'kill' ? result : result.results[0];
    assert.deepEqual([item.status, item.rows[0].blocked], ['failed', action === 'kill' ? null : 'unknown']);
  }
});

test('single kill still rejects a taskkill invocation error', async () => {
  const state = machine({
    listeners: [{ port: target.port, address: '::1', pid: target.pid }], processes: new Map([proc(target.pid)]),
    onKill() { throw new Error('command timed out'); },
  });
  await assert.rejects(service(state).call('kill', target), /command timed out/);
  assert.deepEqual(state.calls, ['netstat', 'query:100', 'taskkill:/PID 100 /T /F']);
});

test('a list query completing during batch verification cannot supply the identity used to end a process', async () => {
  const state = machine({ listeners: [{ port: target.port, address: '::1', pid: target.pid }], processes: new Map([proc(100)]) });
  const queried = Promise.withResolvers();
  const releaseList = Promise.withResolvers();
  const run = state.run;
  let scans = 0;
  state.run = async (file, args) => {
    if (file === programs.netstat && ++scans === 2) {
      releaseList.resolve();
      await listed;
    }
    const reply = await run(file, args);
    if (file === programs.powershell && scans === 1) {
      queried.resolve();
      await releaseList.promise;
    }
    return reply;
  };
  const monitor = service(state);
  const listed = monitor.call('list', {});
  await queried.promise;
  state.processes.set(...proc(100, 'node.exe', { createdAt: '2026-11-17T07:00:00.0000000Z' }));
  const batch = await monitor.call('killBatch', { targets: [target] });
  assert.equal(batch.results[0].status, 'changed');
  assert.deepEqual(state.calls, ['netstat', 'query:100', 'netstat', 'query:100']);
});

test('command failures surface as errors instead of empty results', async () => {
  const state = machine({ listeners: [{ port: 5173, address: '127.0.0.1', pid: 100 }], processes: new Map([proc(100)]) });
  const run = state.run;
  state.run = async (file, args) => file === programs.netstat ? { exitCode: 1, stdout: '' } : run(file, args);
  await assert.rejects(service(state).call('list', {}), /netstat exited with code 1/);
  state.run = async (file, args) => file === programs.powershell ? { exitCode: 1, stdout: '' } : run(file, args);
  await assert.rejects(service(state).call('list', {}), /process query exited with code 1/);
});

test('close aborts running commands, settles requests and refuses new ones', async () => {
  let started;
  const running = new Promise(resolve => { started = resolve; });
  const monitor = new PortMonitorService((file, args, timeoutMs, signal) => {
    started();
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  }, { hostPids: new Set(), refreshSeconds: 5 });
  const pending = monitor.call('list', {});
  await running;
  await monitor.close();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(monitor.inflight.size, 0);
  assert.throws(() => monitor.call('list', {}), /closing/);
});

test('close waits for every batch taskkill to settle and cancels the final scan', async () => {
  const other = { ...target, port: 5174, pid: 101 };
  const targets = [target, other];
  const state = machine({ listeners: targets.map(row => ({ ...row, address: '::1' })), processes: new Map([proc(100), proc(101)]) });
  const started = Promise.withResolvers();
  const last = Promise.withResolvers();
  const run = state.run;
  let commands = 0;
  state.run = async (file, args, timeout, signal) => {
    if (file !== programs.taskkill) return run(file, args);
    if (++commands === 2) started.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    if (args[1] === '101') await last.promise;
    signal.throwIfAborted();
  };
  const monitor = service(state);
  const pending = monitor.call('killBatch', { targets });
  await started.promise;
  const closing = monitor.close();
  assert.throws(() => monitor.call('killBatch', { targets }), /closing/);
  assert.equal(monitor.inflight.size, 1);
  last.resolve();
  await closing;
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(monitor.inflight.size, 0);
  assert.deepEqual(state.calls, ['netstat', 'query:100,101']);
});
