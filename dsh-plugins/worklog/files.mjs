import { randomUUID } from 'node:crypto';
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { initialize, Store } from './core/storage.mjs';
import { fail } from './core/errors.mjs';
import { object } from './core/contract.mjs';

const backupPattern = /^worklog-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z(?:-[0-9a-f-]{36})?\.sqlite$/;

export function localDirectory(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || /^(?:\\\\|\/\/)/.test(value)) fail('INVALID_PATH', 'Select an existing absolute local directory.');
  const directory = realpathSync(value);
  if (/^(?:\\\\|\/\/)/.test(directory) || !lstatSync(directory).isDirectory()) fail('INVALID_PATH', 'The data directory must be local.');
  const file = lstatSync(join(directory, 'worklog.sqlite'), { throwIfNoEntry: false });
  if (file !== undefined && (!file.isFile() || file.isSymbolicLink())) fail('INVALID_PATH', 'worklog.sqlite must be a regular file, not a link.');
  return directory;
}

export function prepareDirectory(input) {
  object(input, ['dataDir', 'initialize']);
  const directory = localDirectory(input.dataDir);
  if (input.initialize !== undefined && input.initialize !== true) fail('INVALID_INPUT', 'initialize must be true when supplied.');
  const database = lstatSync(join(directory, 'worklog.sqlite'), { throwIfNoEntry: false });
  if (input.initialize && database === undefined) {
    if (readdirSync(directory).length) fail('DIRECTORY_NOT_EMPTY', 'Initialization requires an empty directory.');
    initialize(directory);
  }
  const probe = new Store(directory);
  try { return { data_dir: directory, schema_version: probe.schemaVersion() }; }
  finally { probe.close(); }
}

function ownedDirectory(directory, name, create) {
  const path = join(directory, name);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info === undefined) {
    if (!create) return null;
    mkdirSync(path);
    return path;
  }
  if (!info.isDirectory() || info.isSymbolicLink()) fail('INVALID_PATH', `${name} must be a regular directory inside the data directory.`);
  return path;
}

export function createBackup(store) {
  const directory = ownedDirectory(store.directory, 'backups', true);
  return store.backup(join(directory, `worklog-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.sqlite`));
}

export function listBackups(directory) {
  const path = ownedDirectory(directory, 'backups', false);
  const items = [];
  for (const name of path === null ? [] : readdirSync(path)) {
    const match = backupPattern.exec(name);
    if (!match) continue;
    const info = lstatSync(join(path, name));
    if (info.isFile() && !info.isSymbolicLink()) items.push({ name, bytes: info.size, created_at: `${match[1]}T${match[2]}:${match[3]}:${match[4]}.${match[5]}Z` });
  }
  return { directory: join(directory, 'backups'), items: items.sort((a, b) => b.name.localeCompare(a.name)) };
}

function backupFile(directory, name) {
  const listing = listBackups(directory);
  if (!listing.items.some(item => item.name === name)) fail('BACKUP_NOT_FOUND', 'Select a backup listed by Worklog.');
  return join(listing.directory, name);
}

export function deleteBackup(directory, input) {
  object(input, ['name']);
  unlinkSync(backupFile(directory, input.name));
  return { deleted: input.name };
}

export function restoreBackup(directory, input) {
  object(input, ['name', 'destination']);
  const source = backupFile(directory, input.name);
  const target = localDirectory(input.destination);
  if (readdirSync(target).length) fail('DIRECTORY_NOT_EMPTY', 'Restore into an empty directory. The current ledger is never overwritten.');
  const path = join(target, 'worklog.sqlite');
  copyFileSync(source, path, constants.COPYFILE_EXCL);
  try {
    const probe = new Store(target);
    try {
      if (probe.db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || probe.db.prepare('PRAGMA foreign_key_check').all().length) fail('DATABASE_ERROR', 'Backup integrity check failed.');
      return { data_dir: target, schema_version: probe.schemaVersion() };
    } finally { probe.close(); }
  } catch (error) {
    // Only remove the new file this operation exclusively created; the source is untouched.
    unlinkSync(path);
    throw error;
  }
}

export function exportLedger(store, app) {
  const directory = ownedDirectory(store.directory, 'exports', true);
  const destination = join(directory, `worklog-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID()}.json`);
  writeFileSync(destination, `${JSON.stringify(app.export(), null, 2)}\n`, { flag: 'wx' });
  return { destination };
}
