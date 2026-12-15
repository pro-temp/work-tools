import { watch } from 'node:fs';
import { Worklog } from './core/core.mjs';
import { Store } from './core/storage.mjs';
import { fail, publicError, WorklogError } from './core/errors.mjs';
import { syntheticDirectory } from './synthetic.mjs';
import { object } from './core/contract.mjs';
import { markdownReport } from './core/report.mjs';
import { createBackup, deleteBackup, exportLedger, listBackups, localDirectory, restoreBackup } from './files.mjs';

export const readMethods = ['list', 'show', 'search', 'projects', 'report', 'export'];
export const writeMethods = ['add', 'edit', 'done', 'reopen', 'note', 'delete', 'restore'];
const managementMethods = ['report_markdown', 'backups', 'backup', 'delete_backup', 'restore_backup', 'export_file'];

/** One connection and admission queue per plugin instance. Diagnostics contain codes only. */
export function createWorklogService(dataDir, diagnostic, { syntheticOnly = false } = {}) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 24 || (major === 24 && minor < 21)) fail('UNSUPPORTED_NODE', 'Worklog requires Node.js 24.21 or later.');
  const directory = syntheticOnly ? syntheticDirectory(dataDir) : localDirectory(dataDir);
  const store = new Store(directory);
  const app = new Worklog(store);
  const listeners = new Set();
  let state = 'running';
  let pending = Promise.resolve();
  let closeTask;
  let watcher;
  let timer;
  let revision = 0;
  let dataVersion;

  function enqueue(action) {
    if (state !== 'running') return Promise.reject(new WorklogError('SERVICE_CLOSED', 'Worklog is closing or closed.'));
    const task = pending.then(action);
    // The caller receives the original rejection; only the scheduling tail is recovered.
    pending = task.then(() => undefined, () => undefined);
    return task;
  }

  function changed() {
    if (state !== 'running') return;
    revision++;
    for (const listener of listeners) {
      try { listener(); }
      catch { diagnostic('SUBSCRIBER_FAILED'); }
    }
  }

  function checkChanges() {
    const current = store.dataVersion();
    if (current !== dataVersion) {
      dataVersion = current;
      changed();
    }
    return revision;
  }

  try {
    dataVersion = store.dataVersion();
    watcher = watch(directory, (_event, filename) => {
      if (state !== 'running' || (filename !== null && !/^worklog\.sqlite(?:-journal|-wal|-shm)?$/.test(String(filename)))) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        if (state !== 'running') return;
        enqueue(checkChanges).catch(() => diagnostic('WATCH_READ_FAILED'));
      }, 150);
    });
    watcher.on('error', () => diagnostic('WATCH_UNAVAILABLE'));
  } catch (error) {
    store.close();
    throw publicError(error);
  }

  return {
    async call(method, params) {
      if (![...readMethods, ...writeMethods, ...managementMethods].includes(method)) fail('METHOD_NOT_ALLOWED', 'This Worklog method is not exposed.');
      // Accepted requests keep their original content while waiting behind an asynchronous backup.
      const input = structuredClone(params);
      return enqueue(() => {
        if (readMethods.includes(method)) return app[method](input);
        if (method === 'report_markdown') return markdownReport(app.report(input));
        if (method === 'delete_backup') return deleteBackup(directory, input);
        if (method === 'restore_backup') return restoreBackup(directory, input);
        if (['backups', 'backup', 'export_file'].includes(method)) {
          object(input, []);
          if (method === 'backups') return listBackups(directory);
          if (method === 'backup') return createBackup(store);
          return exportLedger(store, app);
        }
        const receipt = app.write(method, input);
        changed();
        return receipt;
      });
    },
    changes() { return enqueue(checkChanges); },
    info() { return enqueue(() => ({ data_dir: directory, schema_version: store.schemaVersion(), revision: checkChanges() })); },
    backup(destination) { return enqueue(() => store.backup(destination)); },
    subscribe(listener) {
      if (state !== 'running') fail('SERVICE_CLOSED', 'Worklog is closing or closed.');
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    close() {
      if (closeTask) return closeTask;
      state = 'draining';
      clearTimeout(timer);
      watcher.close();
      listeners.clear();
      closeTask = pending.then(() => {
        try { store.close(); }
        finally { state = 'closed'; }
      });
      return closeTask;
    },
  };
}
