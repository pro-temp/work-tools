import assert from 'node:assert/strict';
import test from 'node:test';
import { buildRows, parseNetstat, parseProcesses, processScript } from './scan.mjs';

// Header and state text vary by Windows display language; only the row structure is stable.
const netstat = [
  '',
  '活动连接',
  '',
  '  协议  本地地址          外部地址        状态           PID',
  '  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       2408',
  '  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       100',
  '  TCP    127.0.0.1:5173         127.0.0.1:50000        ESTABLISHED     100',
  '  TCP    127.0.0.1:50000        127.0.0.1:5173         ESTABLISHED     900',
  '  TCP    0.0.0.0:8080           0.0.0.0:0              ABHÖREN         200',
  '  TCP    [::]:8080              [::]:0                 LISTENING       200',
  '  TCP    [::1]:5174             [::]:0                 LISTENING       300',
  '  TCP    [fe80::1%5]:9000       [::]:0                 LISTENING       400',
  '  UDP    0.0.0.0:5353           *:*                                    500',
  '  UDP    [::]:5353              *:*                                    500',
].join('\r\n');

test('netstat parsing keeps only TCP listeners, whatever the display language', () => {
  assert.deepEqual(parseNetstat(netstat), [
    { port: 135, address: '0.0.0.0', pid: 2408 },
    { port: 5173, address: '127.0.0.1', pid: 100 },
    { port: 8080, address: '0.0.0.0', pid: 200 },
    { port: 8080, address: '::', pid: 200 },
    { port: 5174, address: '::1', pid: 300 },
    { port: 9000, address: 'fe80::1%5', pid: 400 },
  ]);
});

test('the process script filters only by the given PIDs and keeps one-row results as arrays', () => {
  const script = processScript([12, 345]);
  assert.match(script, /-Filter 'ProcessId=12 OR ProcessId=345'/);
  assert.match(script, /ConvertTo-Json -Compress -InputObject @\(/);
  assert.match(script, /UTF8Encoding/);
});

test('process rows accept unreadable command lines and reject other shapes', () => {
  const row = { pid: 4, name: 'System', parentPid: 0, sessionId: 0, createdAt: '2026-11-14T02:25:35.3442410Z', command: null };
  assert.deepEqual(parseProcesses(JSON.stringify([row, { ...row, pid: 5, createdAt: null }])), [row, { ...row, pid: 5, createdAt: null }]);
  assert.deepEqual(parseProcesses('[]'), []);
  assert.throws(() => parseProcesses(JSON.stringify(row)), /invalid list/);
  assert.throws(() => parseProcesses(JSON.stringify([{ ...row, pid: '4' }])), /invalid row/);
  assert.throws(() => parseProcesses(JSON.stringify([{ ...row, command: 1 }])), /invalid row/);
});

test('rows merge address families, classify scope and refuse protected processes', () => {
  const created = '2026-11-17T06:00:00.0000000Z';
  const info = (pid, name, extra = {}) => [pid, { pid, name, parentPid: 1, sessionId: 1, createdAt: created, command: null, ...extra }];
  const processes = new Map([
    info(4, 'System', { sessionId: 0 }),
    info(100, 'node.exe', { command: '"node.exe" node_modules/vite/bin/vite.js --port 5173' }),
    info(101, 'java.exe', { command: 'java -jar app.jar --spring-boot' }),
    info(200, 'wslrelay.exe'),
    info(300, 'DeepSeek Harness.exe'),
    info(400, 'mysqld.exe', { sessionId: 0 }),
    info(500, 'python.exe', { createdAt: null }),
    [600, null],
  ]);
  const listeners = [
    { port: 445, address: '0.0.0.0', pid: 4 },
    { port: 5173, address: '::1', pid: 100 },
    { port: 5173, address: '127.0.0.1', pid: 101 },
    { port: 8080, address: '::', pid: 200 },
    { port: 8080, address: '0.0.0.0', pid: 200 },
    { port: 8080, address: '0.0.0.0', pid: 200 },
    { port: 6185, address: '127.0.0.1', pid: 300 },
    { port: 3306, address: '0.0.0.0', pid: 400 },
    { port: 8000, address: '127.0.0.1', pid: 500 },
    { port: 9000, address: '0.0.0.0', pid: 600 },
  ];
  const rows = buildRows(listeners, processes, new Set([300]));
  assert.deepEqual(rows.map(row => [row.port, row.pid, row.blocked]), [
    [445, 4, 'system'], [3306, 400, 'system'], [5173, 100, null], [5173, 101, null],
    [6185, 300, 'host'], [8000, 500, 'unknown'], [8080, 200, 'forwarder'], [9000, 600, 'unknown'],
  ]);
  const byPid = new Map(rows.map(row => [row.pid, row]));
  assert.deepEqual(byPid.get(200).addresses, ['0.0.0.0', '::']);
  assert.equal(byPid.get(200).loopback, false);
  assert.equal(byPid.get(100).loopback, true);
  assert.equal(byPid.get(101).loopback, true);
  assert.equal(byPid.get(100).label, 'Vite');
  assert.equal(byPid.get(101).label, 'Spring Boot');
  assert.equal(byPid.get(400).system, true);
  assert.equal(byPid.get(300).system, false);
  assert.deepEqual([byPid.get(600).name, byPid.get(600).label, byPid.get(600).createdAt, byPid.get(600).system], [null, null, null, false]);
});
