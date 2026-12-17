// Runs inside the installed DSH Node runtime with the real Typert gateway, connection and local subprocess
// services. Real netstat, CIM and taskkill run against synthetic loopback servers only.
const assert = require('node:assert/strict');
const { mountWindow, resolveAuthPeers } = require('./check-ui-connection.cjs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { createRequire, registerHooks } = require('node:module');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

function startServer(host, count) {
  const script = `const { createServer } = require('node:http');
    const listening = Array.from({ length: Number(process.argv[2]) }, () => new Promise(resolve => {
      const server = createServer();
      server.listen(0, process.argv[1], () => resolve(server.address().port));
    }));
    Promise.all(listening).then(ports => process.send(ports));`;
  const child = spawn(process.execPath, ['-e', script, host, String(count)], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
  });
  const ports = once(child, 'message', { signal: AbortSignal.timeout(10000) }).then(([ports]) => ports);
  return { child, ports, exited: new Promise(done => child.once('close', done)) };
}

async function main() {
  const runtime = createRequire(join(process.argv[2], 'package.json'));
  const external = new Map(['@deepseek-ai/schemastery', '@deepseek-ai/dsh-typert-protocol'].map(name => [name, pathToFileURL(runtime.resolve(name)).href]));
  const hook = registerHooks({ resolve(specifier, context, next) { return next(external.has(specifier) ? external.get(specifier) : specifier, context); } });
  const { Context } = runtime('@deepseek-ai/cordis');
  const { TypertRegistry } = runtime('@deepseek-ai/dsh-typert-registry');
  const { RemoteAccessService } = runtime('@deepseek-ai/dsh-api-remote-access');
  const { TypertGatewayService } = runtime('@deepseek-ai/dsh-api-gateway');
  const { Peer } = runtime('@deepseek-ai/dsh-client-connection');
  const { LocalSubprocessRuntime } = runtime('@deepseek-ai/dsh-subprocess-local');
  const plugin = await import(pathToFileURL(resolve(__dirname, '../port-monitor/index.js')));
  const own = createServer();
  const root = new Context();
  const loopback = startServer('127.0.0.1', 1);
  const ipv6 = startServer('::1', 2);
  const other = startServer('127.0.0.1', 1);
  const servers = [loopback, ipv6, other];
  try {
    const [[port], ipv6Ports, [otherPort]] = await Promise.all(servers.map(server => server.ports));
    own.listen(0, '127.0.0.1');
    await once(own, 'listening');
    await root.plugin(TypertRegistry);
    await root.plugin(RemoteAccessService);
    await root.plugin(TypertGatewayService);
    resolveAuthPeers(root, runtime);
    const browser = await mountWindow(root, runtime);
    await root.plugin(LocalSubprocessRuntime);
    const fiber = root.plugin(plugin, { refreshSeconds: 5 });
    await fiber;
    const invoke = (action, params, peer = browser) => root.typertGateway.invoke({ namespace: 'portMonitor', method: 'request', args: { action, params }, peer });
    const find = (rows, port, pid) => rows.find(row => row.port === port && row.pid === pid);
    const target = ({ port, pid, createdAt }) => ({ port, pid, createdAt });

    const listed = await invoke('list', {});
    assert.equal(listed.refreshSeconds, 5);
    const a = find(listed.rows, port, loopback.child.pid);
    assert.deepEqual([a.pid, a.addresses, a.loopback, a.blocked, a.system], [loopback.child.pid, ['127.0.0.1'], true, null, false]);
    assert.match(a.command, /createServer/);
    assert.match(a.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);
    const [b, c] = ipv6Ports.map(port => find(listed.rows, port, ipv6.child.pid));
    assert.deepEqual([b.pid, b.addresses, b.loopback], [ipv6.child.pid, ['::1'], true]);
    const d = find(listed.rows, otherPort, other.child.pid);
    const self = find(listed.rows, own.address().port, process.pid);
    assert.deepEqual([self.pid, self.blocked], [process.pid, 'host']);

    await assert.rejects(invoke('list', {}, new Peer(root, { principal: { kind: 'owner' } })), { code: 'port-monitor/ui-required' });
    await assert.rejects(invoke('list', {}, new Peer(root, { principal: { kind: 'test-guest' } })), { code: 'remote-access/denied' });
    await assert.rejects(invoke('list', { all: true }), { code: 'port-monitor/request-failed', details: {} });
    await assert.rejects(root.portMonitor.request('list', {}), { code: 'port-monitor/owner-required' });
    const protectedBatch = { targets: [target(self)] };
    await assert.rejects(invoke('killBatch', protectedBatch, new Peer(root, { principal: { kind: 'owner' } })), { code: 'port-monitor/ui-required' });
    await assert.rejects(invoke('killBatch', protectedBatch, new Peer(root, { principal: { kind: 'test-guest' } })), { code: 'remote-access/denied' });
    await assert.rejects(root.portMonitor.request('killBatch', protectedBatch), { code: 'port-monitor/owner-required' });
    await assert.rejects(invoke('killBatch', { targets: [target(b), { ...target(c), extra: true }] }), { code: 'port-monitor/request-failed' });
    // A deployment that trusts remote authorities may serve this browser peer to another machine.
    root.connection.allowsRemoteAuthorities = true;
    await assert.rejects(invoke('list', {}), { code: 'port-monitor/ui-required' });
    await assert.rejects(invoke('killBatch', protectedBatch), { code: 'port-monitor/ui-required' });
    root.connection.allowsRemoteAuthorities = false;

    const stale = await invoke('kill', { ...target(a), createdAt: '2000-01-01T00:00:00.0000000Z' });
    assert.equal(stale.status, 'changed');
    assert.equal(loopback.child.exitCode, null);
    assert.equal((await invoke('kill', target(self))).status, 'protected');
    const shared = listed.rows.filter(row => row.port === a.port && row.pid !== a.pid);
    assert.deepEqual(await invoke('kill', target(a)), { status: 'killed', exitCode: 0, rows: shared });
    await loopback.exited;
    assert.equal(find((await invoke('list', {})).rows, port, a.pid), undefined);
    assert.deepEqual(await invoke('kill', target(a)), { status: 'gone' });

    const targets = [b, self, c, a, d].map(target);
    const batch = await invoke('killBatch', { targets });
    assert.deepEqual(batch.results.map(target), targets);
    assert.deepEqual(batch.results.map(result => result.status), ['killed', 'protected', 'killed', 'gone', 'killed']);
    for (const index of [0, 2, 4]) {
      const result = batch.results[index];
      assert.equal(result.exitCode, 0);
      assert.deepEqual(result.remainingListeners, batch.snapshot.rows.filter(row => row.port === result.port));
    }
    await Promise.all([ipv6.exited, other.exited]);
    assert.ok(batch.snapshot.rows.every(row => row.pid !== b.pid && row.pid !== d.pid));
    assert.equal(find(batch.snapshot.rows, self.port, self.pid).blocked, 'host');

    const monitor = root.portMonitor.monitor;
    await fiber.dispose();
    assert.equal(monitor.closed, true);
    assert.equal(root.get('portMonitor'), undefined);
    assert.throws(() => monitor.call('list', {}), /closing/);
    console.log(JSON.stringify({ status: 'passed', host: process.versions.node, runtime: runtime.resolve('@deepseek-ai/dsh/package.json'), checks: ['RPC', 'local browser only', 'input validation', 'IPv4/IPv6 listing', 'stale identity', 'protected Host', 'kill', 'batch: 3 listeners on 2 processes', 'unload'] }));
  } finally {
    own.close();
    for (const server of servers) server.child.kill();
    await Promise.all(servers.map(server => server.exited));
    await root.fiber.dispose();
    hook.deregister();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
