import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { configAction, configPath } from '../scripts/lib/config.mjs';
import { acquireSlot, DEFAULT_MAX_CONCURRENCY, releaseSlot } from '../scripts/lib/slots.mjs';
import { temporary } from './fixture.mjs';

test('acquireSlot defaults to 4 concurrent slots when config is absent or omits max_concurrency', async (t) => {
  const root = temporary(t);
  const slotsFile = join(root, 'slots.json');
  assert.equal(DEFAULT_MAX_CONCURRENCY, 4);

  for (let i = 1; i <= 4; i++) {
    const res = await acquireSlot({ attempt_id: `a-${i}`, run_dir: join(root, `run-${i}`), runner_pid: process.pid }, slotsFile);
    assert.equal(res.ok, true);
    assert.equal(res.max_concurrency, 4);
    assert.equal(res.active_count, i);
  }
  const fifth = await acquireSlot({ attempt_id: 'a-5', run_dir: join(root, 'run-5'), runner_pid: process.pid }, slotsFile);
  assert.equal(fifth.ok, false);
  assert.equal(fifth.error_kind, 'slots_full');
  assert.equal(fifth.max_concurrency, 4);

  for (let i = 1; i <= 4; i++) await releaseSlot(`a-${i}`, slotsFile);
});

test('acquireSlot honors configured max_concurrency and enforces it as the per-run ceiling', async (t) => {
  const root = temporary(t);
  const slotsFile = join(root, 'slots.json');
  await configAction('set-concurrency', { max_concurrency: 5 });

  for (let i = 1; i <= 5; i++) {
    const res = await acquireSlot({ attempt_id: `b-${i}`, run_dir: join(root, `run-${i}`), runner_pid: process.pid }, slotsFile);
    assert.equal(res.ok, true);
    assert.equal(res.max_concurrency, 5);
  }
  const sixth = await acquireSlot({ attempt_id: 'b-6', run_dir: join(root, 'run-6'), runner_pid: process.pid }, slotsFile);
  assert.equal(sixth.ok, false);
  assert.equal(sixth.error_kind, 'slots_full');
  assert.equal(sixth.max_concurrency, 5);

  for (let i = 1; i <= 5; i++) await releaseSlot(`b-${i}`, slotsFile);

  const tightened1 = await acquireSlot({ attempt_id: 'c-1', run_dir: join(root, 'tight-1'), max_concurrency: 1, runner_pid: process.pid }, slotsFile);
  assert.equal(tightened1.ok, true);
  assert.equal(tightened1.max_concurrency, 1);
  const tightened2 = await acquireSlot({ attempt_id: 'c-2', run_dir: join(root, 'tight-2'), max_concurrency: 1, runner_pid: process.pid }, slotsFile);
  assert.equal(tightened2.ok, false);
  assert.equal(tightened2.error_kind, 'slots_full');
  await releaseSlot('c-1', slotsFile);

  for (const invalid of [0, -1, 6, 2.5, '2', true]) {
    const bad = await acquireSlot({ attempt_id: 'bad', run_dir: join(root, 'bad'), max_concurrency: invalid, runner_pid: process.pid }, slotsFile);
    assert.equal(bad.ok, false);
    assert.equal(bad.error_kind, 'invalid_max_concurrency');
    assert.equal(bad.max_concurrency, 5);
  }
});

test('acquireSlot fails closed on corrupt or invalid config.json', async (t) => {
  const root = temporary(t);
  const slotsFile = join(root, 'slots.json');
  mkdirSync(dirname(configPath()), { recursive: true });

  for (const raw of ['{', '[]', '{"risk_gate":{"jev_api_key":fixture-secret}}', '{"version":2}', '{"version":1,"max_concurrency":0}', '{"version":1,"max_concurrency":"4"}']) {
    writeFileSync(configPath(), raw);
    const res = await acquireSlot({ attempt_id: 'corrupt', run_dir: join(root, 'run'), runner_pid: process.pid }, slotsFile);
    assert.equal(res.ok, false);
    assert.equal(res.error_kind, 'invalid_config');
    assert.doesNotMatch(res.message, /fixture-sec/);
  }
});
