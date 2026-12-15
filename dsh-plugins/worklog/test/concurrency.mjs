import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fixture } from './helpers.mjs';

const run = promisify(execFile);

async function writeExternally(directory, command, input) {
  const { stdout } = await run(process.execPath, ['--input-type=module', '-e', `
    import { Store } from './core/storage.mjs';
    import { Worklog } from './core/core.mjs';
    const [, directory, command, input] = process.argv;
    const store = new Store(directory);
    try { console.log(JSON.stringify(new Worklog(store).write(command, JSON.parse(input)))); }
    finally { store.close(); }
  `, directory, command, JSON.stringify(input)], {
    cwd: new URL('../', import.meta.url), timeout: 15_000, windowsHide: true,
    env: { ...process.env, NODE_OPTIONS: '', WORKLOG_DATA_DIR: '' },
  });
  return JSON.parse(stdout);
}

test('independent writer and native service replay identical requests and notify external commits', async t => {
  const { directory, service } = fixture(t);
  const input = { operation_id: 'writer-service-shared', title: 'Shared synthetic task' };
  const fromWriter = await writeExternally(directory, 'add', input);
  const fromService = await service.call('add', input);
  assert.deepEqual(fromService, fromWriter);
  const revision = await service.changes();
  const changed = Promise.withResolvers();
  const unsubscribe = service.subscribe(() => changed.resolve());
  const timer = setTimeout(() => changed.reject(new Error('External commit notification timed out')), 10000);
  try {
    const completion = { operation_id: 'writer-done', task_id: fromWriter.task.id, outcome: 'Shared outcome', validation: 'not_run' };
    const receipt = await writeExternally(directory, 'done', completion);
    await changed.promise;
    assert.ok(await service.changes() > revision);
    await service.call('reopen', { operation_id: 'native-reopen', task_id: fromWriter.task.id });
    assert.deepEqual(await writeExternally(directory, 'done', completion), receipt);
    assert.equal((await service.call('show', { task_id: fromWriter.task.id })).task.status, 'active');
  } finally { clearTimeout(timer); unsubscribe(); }
});

test('simultaneous independent core/service writes with one operation ID create only one event', async t => {
  const { directory, service } = fixture(t);
  const input = { operation_id: 'concurrent-same-id', title: 'Concurrent fixture' };
  const [fromWriter, fromService] = await Promise.all([writeExternally(directory, 'add', input), service.call('add', input)]);
  assert.deepEqual(fromWriter, fromService);
  assert.equal((await service.call('show', { task_id: fromService.task.id })).activity.length, 1);
});
