import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Worklog } from '../core/core.mjs';
import { Store } from '../core/storage.mjs';
import { createWorklogService } from '../service.mjs';
import { fixture } from './helpers.mjs';

for (const version of [1, 2, 3]) {
  test(`schema v${version}: native reads/writes preserve receipts and never migrate`, async t => {
    const { service, directory } = fixture(t, version);
    const request = { operation_id: 'create', title: 'Synthetic task', project: 'Fixture' };
    const created = await service.call('add', request);
    assert.deepEqual(await service.call('add', request), created);
    await assert.rejects(service.call('add', { ...request, title: 'Changed request' }), { code: 'OPERATION_CONFLICT' });
    const done = { operation_id: 'done', task_id: created.task.id, outcome: 'Synthetic outcome', validation: 'passed', validation_note: 'Fixture check' };
    const receipt = await service.call('done', done);
    await service.call('reopen', { operation_id: 'reopen', task_id: created.task.id });
    assert.deepEqual(await service.call('done', done), receipt);
    assert.equal((await service.call('show', { task_id: created.task.id })).task.status, 'active');
    await service.call('note', { operation_id: 'note', task_id: created.task.id, text: 'Synthetic note' });
    await service.call('edit', { operation_id: 'edit', task_id: created.task.id, title: 'Updated fixture' });
    assert.equal((await service.call('search', { query: 'Updated' })).length, 1);
    assert.equal((await service.call('projects', {}))[0].active, 1);
    const report = await service.call('report', { from: '2020-01-01', to: '2100-01-01', timezone: 'Asia/Taipei' });
    assert.equal(report.completion_event_count, 1);
    assert.equal(report.effective_outcome_count, 0);
    const store = new Store(directory);
    try {
      assert.equal(store.schemaVersion(), version);
      assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally { store.close(); }
    for (const method of ['init', 'migrate', 'import', 'import-todoist', 'toString', 'constructor']) {
      await assert.rejects(service.call(method, {}), { code: 'METHOD_NOT_ALLOWED' });
    }
  });
}

test('failed input and notification listeners cannot poison the queue or committed receipt', async t => {
  const { service, diagnostics } = fixture(t);
  service.subscribe(() => { throw new Error('Sensitive request must not enter logs'); });
  await assert.rejects(service.call('add', { operation_id: 'invalid' }), { code: 'INVALID_INPUT' });
  const result = await service.call('add', { operation_id: 'valid', title: 'After failure' });
  assert.equal(result.changed, true);
  assert.equal((await service.call('list', {})).length, 1);
  assert.deepEqual(diagnostics, ['SUBSCRIBER_FAILED']);
});

test('backup holds the queue; draining settles accepted immutable requests and rejects old references', async t => {
  const { service, directory } = fixture(t);
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const original = Store.prototype.backup;
  t.mock.method(Store.prototype, 'backup', async function(destination) {
    started.resolve();
    await gate.promise;
    return original.call(this, destination);
  });
  mkdirSync(join(directory, 'snapshot'));
  const backup = service.backup(join(directory, 'snapshot/worklog.sqlite'));
  await started.promise;
  const input = { operation_id: 'queued', title: 'Original accepted content' };
  const write = service.call('add', input);
  input.title = 'Caller mutated its object';
  const closing = service.close();
  assert.equal(service.close(), closing);
  try { await assert.rejects(service.call('list', {}), { code: 'SERVICE_CLOSED' }); }
  finally { gate.resolve(); }
  await backup;
  assert.equal((await write).task.title, 'Original accepted content');
  await closing;
  await assert.rejects(service.changes(), { code: 'SERVICE_CLOSED' });
  const snapshot = new Store(join(directory, 'snapshot'));
  try { assert.equal(new Worklog(snapshot).list().length, 0); }
  finally { snapshot.close(); }
  const current = new Store(directory);
  try { assert.equal(new Worklog(current).list().length, 1); }
  finally { current.close(); }
});

test('failed backup and busy writes retain recovery and do not overwrite a destination', async t => {
  const { service, directory } = fixture(t);
  const target = join(directory, 'backup.sqlite');
  await service.backup(target);
  const before = readFileSync(target);
  await assert.rejects(service.backup(target), { code: 'DESTINATION_EXISTS' });
  assert.deepEqual(readFileSync(target), before);
  const other = new Store(directory);
  const input = { operation_id: 'after-lock', title: 'After lock' };
  other.db.exec('BEGIN IMMEDIATE');
  try { await assert.rejects(service.call('add', input), { code: 'DATABASE_BUSY' }); }
  finally { other.db.exec('ROLLBACK'); other.close(); }
  assert.equal((await service.call('add', input)).changed, true);
});

test('missing databases and synthetic-only restrictions never create files or select defaults', async t => {
  const { service, directory } = fixture(t);
  await service.close();
  unlinkSync(join(directory, 'worklog.sqlite'));
  assert.throws(() => createWorklogService(directory, () => {}));
  assert.equal(existsSync(join(directory, 'worklog.sqlite')), false);
  assert.throws(() => createWorklogService(undefined, () => {}), { code: 'INVALID_PATH' });
  const unmarked = join(directory, 'unmarked');
  mkdirSync(unmarked);
  assert.throws(() => createWorklogService(unmarked, () => {}, { syntheticOnly: true }), { code: 'SYNTHETIC_ONLY' });
});

test('local mode opens an ordinary existing ledger without a synthetic marker', async t => {
  const { service, directory } = fixture(t);
  await service.close();
  unlinkSync(join(directory, '.dsh-worklog-synthetic.json'));
  const local = createWorklogService(directory, () => {});
  try {
    const input = { operation_id: 'local-add', title: 'Local mode fixture' };
    const receipt = await local.call('add', input);
    assert.deepEqual(await local.call('add', input), receipt);
  } finally { await local.close(); }
  await assert.rejects(local.call('list', {}), { code: 'SERVICE_CLOSED' });
});
