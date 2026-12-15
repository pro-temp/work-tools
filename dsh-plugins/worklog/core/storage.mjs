import { randomUUID } from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';
import { closeSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, openSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fail, publicError } from './errors.mjs';

const APP_ID = 0x574c4f47;
const VERSION = 3;
const IMPORT_SCHEMA = `
CREATE TABLE source_imports (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK(source='todoist'),
  imported_at TEXT NOT NULL,
  exported_at TEXT NOT NULL,
  raw_json TEXT NOT NULL CHECK(json_valid(raw_json)),
  result_json TEXT NOT NULL CHECK(json_valid(result_json))
) STRICT;
CREATE TABLE source_tasks (
  source TEXT NOT NULL,
  source_id TEXT NOT NULL,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id),
  fingerprint TEXT NOT NULL,
  import_id TEXT NOT NULL REFERENCES source_imports(id),
  PRIMARY KEY(source,source_id)
) STRICT;`;
const ACTIVITY_COLUMNS = `
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL UNIQUE,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  kind TEXT NOT NULL CHECK(kind IN ('created','edited','completed','reopened','work_note','done_noop','reopen_noop','deleted','restored','delete_noop','restore_noop')),
  occurred_at TEXT NOT NULL,
  request_fingerprint TEXT NOT NULL,
  result_json TEXT NOT NULL CHECK(json_valid(result_json)),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json))`;
const SCHEMA = `
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK(length(title)>0),
  project TEXT,
  status TEXT NOT NULL CHECK(status IN ('active','completed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
) STRICT;
CREATE TABLE task_activity (${ACTIVITY_COLUMNS}) STRICT;
CREATE INDEX activity_task ON task_activity(task_id, seq);
CREATE INDEX activity_time ON task_activity(occurred_at, seq);
${IMPORT_SCHEMA}
PRAGMA application_id=${APP_ID};
PRAGMA user_version=${VERSION};`;

export function localPath(value, name = 'data directory') {
  if (typeof value !== 'string' || !value.trim()) fail('DATA_DIR_REQUIRED', `${name} must be explicitly supplied.`);
  if (/^(?:\\\\|\/\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(value)) fail('INVALID_PATH', `${name} must be a local filesystem path.`);
  return resolve(value);
}

function checkSchema(db) {
  const version = db.prepare('PRAGMA user_version').get().user_version;
  const app = db.prepare('PRAGMA application_id').get().application_id;
  if (![1, 2, VERSION].includes(version) || app !== APP_ID) {
    fail('UNSUPPORTED_DATABASE', `Expected Worklog schema 1, 2 or 3; found version ${version}, application ${app}.`, 6);
  }
  db.prepare('SELECT id,title,project,status,created_at,updated_at FROM tasks LIMIT 0').all();
  db.prepare('SELECT seq,operation_id,task_id,kind,occurred_at,request_fingerprint,result_json,payload_json FROM task_activity LIMIT 0').all();
  if (version >= 2) {
    db.prepare('SELECT id,source,imported_at,exported_at,raw_json,result_json FROM source_imports LIMIT 0').all();
    db.prepare('SELECT source,source_id,task_id,fingerprint,import_id FROM source_tasks LIMIT 0').all();
  }
  if (version >= 3) db.prepare('SELECT deleted_at FROM tasks LIMIT 0').all();
}

// Without create, SQLite opens with mode=rw and never leaves an empty file where a database is missing.
function connect(path, { timeout = 2000, create = false } = {}) {
  const location = pathToFileURL(path);
  location.searchParams.set('mode', create ? 'rwc' : 'rw');
  const db = new DatabaseSync(location, { timeout, enableForeignKeyConstraints: true, allowExtension: false });
  db.exec(`PRAGMA busy_timeout=${timeout}`);
  return db;
}

/** Build the schema in a private file, then publish it under the final name in one step. */
function publishNewDatabase(path) {
  const staging = join(dirname(path), `.worklog-init-${randomUUID()}.sqlite`);
  try {
    const db = connect(staging, { create: true });
    try { db.exec(`BEGIN IMMEDIATE;${SCHEMA}\nCOMMIT;`); }
    finally { db.close(); }
    try { linkSync(staging, path); }
    catch (error) {
      if (error.code === 'EEXIST') return false;
      copyFileSync(staging, path, constants.COPYFILE_EXCL); // Volumes without hard links.
    }
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    try { rmSync(staging, { force: true }); } catch { /* A leftover staging file is never opened again. */ }
  }
}

export function initialize(dataDir) {
  const directory = localPath(dataDir);
  let db;
  try {
    mkdirSync(directory, { recursive: true });
    const path = join(directory, 'worklog.sqlite');
    const created = !existsSync(path) && publishNewDatabase(path);
    db = connect(path);
    checkSchema(db);
    return { data_dir: directory, database: path, schema_version: db.prepare('PRAGMA user_version').get().user_version, initialized: created };
  } catch (error) { throw publicError(error); }
  finally { db?.close(); }
}

/** Explicit maintenance only. Reads and ordinary task writes never migrate an existing DB. */
export async function migrate(dataDir) {
  const store = new Store(dataDir);
  try {
    if (store.schemaVersion() === VERSION) return { migrated: false, from_version: VERSION, schema_version: VERSION, backup: null };
    const backupPath = join(store.directory, `before-migrate-${randomUUID()}.sqlite`);
    await store.backup(backupPath);
    return store.transaction(true, () => {
      // Another migrator may have finished while this process was backing up.
      const from = store.schemaVersion();
      if (from === VERSION) return { migrated: false, from_version: from, schema_version: VERSION, backup: backupPath };
      checkSchema(store.db);
      if (store.db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' || store.db.prepare('PRAGMA foreign_key_check').all().length) {
        fail('DATABASE_ERROR', 'Database integrity check failed; migration was not applied.', 6);
      }
      const sequence = store.db.prepare("SELECT seq FROM sqlite_sequence WHERE name='task_activity'").get()?.seq ?? 0;
      store.db.exec(`
        ALTER TABLE tasks ADD COLUMN deleted_at TEXT;
        CREATE TABLE task_activity_v3 (${ACTIVITY_COLUMNS}) STRICT;
        INSERT INTO task_activity_v3 (seq,operation_id,task_id,kind,occurred_at,request_fingerprint,result_json,payload_json)
          SELECT seq,operation_id,task_id,kind,occurred_at,request_fingerprint,result_json,payload_json FROM task_activity ORDER BY seq;
        DROP TABLE task_activity;
        ALTER TABLE task_activity_v3 RENAME TO task_activity;
        CREATE INDEX activity_task ON task_activity(task_id, seq);
        CREATE INDEX activity_time ON task_activity(occurred_at, seq);
      `);
      store.db.prepare("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='task_activity'").run(sequence);
      if (from === 1) store.db.exec(IMPORT_SCHEMA);
      store.db.exec(`PRAGMA user_version=${VERSION}`);
      checkSchema(store.db);
      if (store.db.prepare('PRAGMA foreign_key_check').all().length) fail('DATABASE_ERROR', 'Migration foreign key check failed.', 6);
      return { migrated: true, from_version: from, schema_version: VERSION, backup: backupPath };
    });
  } finally { store.close(); }
}

/** SQLite persistence only. Business transitions live in core.mjs. */
export class Store {
  constructor(dataDir, { timeout = 2000 } = {}) {
    if (!Number.isInteger(timeout) || timeout < 0 || timeout > 10000) fail('INVALID_INPUT', 'timeout must be 0..10000 milliseconds.');
    this.directory = localPath(dataDir);
    this.path = join(this.directory, 'worklog.sqlite');
    try { this.db = connect(this.path, { timeout }); }
    catch (error) {
      if (!existsSync(this.path)) fail('NOT_INITIALIZED', 'Database not found. Run init with this data directory first.', 3);
      throw publicError(error);
    }
    try { checkSchema(this.db); }
    catch (error) { this.db.close(); throw publicError(error); }
  }

  close() { this.db.close(); }

  transaction(write, callback) {
    try {
      this.db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN');
      try {
        const result = callback();
        this.db.exec('COMMIT');
        return result;
      } catch (error) {
        // SQLite may already have rolled back (for example on disk full); keep the original error.
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
        throw error;
      }
    } catch (error) { throw publicError(error); }
  }

  receipt(operationId) {
    return this.db.prepare('SELECT request_fingerprint,result_json FROM task_activity WHERE operation_id=?').get(operationId);
  }

  schemaVersion() { return this.db.prepare('PRAGMA user_version').get().user_version; }
  dataVersion() { return this.db.prepare('PRAGMA data_version').get().data_version; }
  latestTime() {
    // A historical import can append an older occurred_at. Preserve the clock guard using
    // the timestamp index, including the real time when an import was recorded.
    const eventTime = this.db.prepare('SELECT MAX(occurred_at) AS time FROM task_activity').get().time;
    const importTime = this.schemaVersion() >= 2
      ? this.db.prepare('SELECT MAX(imported_at) AS time FROM source_imports').get().time : null;
    return [eventTime, importTime].filter(Boolean).sort().at(-1);
  }
  ensureImportSchema() { if (this.schemaVersion() === 1) this.db.exec(`${IMPORT_SCHEMA}\nPRAGMA user_version=2;`); }
  importReceipt(id) { return this.schemaVersion() >= 2 ? this.db.prepare('SELECT result_json FROM source_imports WHERE id=?').get(id) : null; }
  sourceTask(sourceId) { return this.schemaVersion() >= 2 ? this.db.prepare("SELECT * FROM source_tasks WHERE source='todoist' AND source_id=?").get(sourceId) : null; }
  importHistory() { return this.schemaVersion() >= 2 ? this.db.prepare('SELECT id,source,imported_at,exported_at FROM source_imports ORDER BY imported_at,id').all().map(row => ({ ...row })) : []; }
  importArchives() { return this.schemaVersion() >= 2 ? this.db.prepare('SELECT * FROM source_imports ORDER BY imported_at,id').all() : []; }
  beginImport({ id, imported_at, exported_at, raw_json }) {
    this.db.prepare("INSERT INTO source_imports VALUES (?,'todoist',?,?,?,'{}')").run(id, imported_at, exported_at, raw_json);
  }
  mapSourceTask({ source_id, task_id, fingerprint, import_id }) {
    this.db.prepare("INSERT INTO source_tasks VALUES ('todoist',?,?,?,?)").run(source_id, task_id, fingerprint, import_id);
  }
  saveImportReceipt(id, result) { this.db.prepare('UPDATE source_imports SET result_json=? WHERE id=?').run(JSON.stringify(result), id); }
  task(id) { const row = this.db.prepare('SELECT * FROM tasks WHERE id=?').get(id); return row ? { ...row, deleted_at: row.deleted_at ?? null } : null; }
  deletionClause(deleted = 'exclude') {
    if (deleted === 'include') return '1';
    if (this.schemaVersion() < 3) return deleted === 'only' ? '0' : '1';
    return deleted === 'only' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL';
  }
  tasks({ status, project, deleted = 'exclude' } = {}) {
    const where = [this.deletionClause(deleted)], args = [];
    if (status) { where.push('status=?'); args.push(status); }
    if (project !== undefined) { where.push('project IS ?'); args.push(project); }
    return this.db.prepare(`SELECT * FROM tasks WHERE ${where.join(' AND ')} ORDER BY created_at,id`)
      .all(...args).map(row => ({ ...row, deleted_at: row.deleted_at ?? null }));
  }
  projectCounts() {
    return this.db.prepare(`SELECT project,SUM(status='active') AS active,SUM(status='completed') AS completed FROM tasks WHERE ${this.deletionClause()} GROUP BY project ORDER BY project`)
      .all().map(row => ({ ...row }));
  }
  searchTasks(pattern, status, limit) {
    return this.db.prepare(`SELECT * FROM tasks WHERE (title LIKE ? ESCAPE '\\' OR project LIKE ? ESCAPE '\\')
      AND ${this.deletionClause()} ${status ? 'AND status=?' : ''} ORDER BY updated_at DESC,id LIMIT ?`)
      .all(pattern, pattern, ...(status ? [status] : []), limit).map(row => ({ ...row, deleted_at: row.deleted_at ?? null }));
  }
  insertTask(task) { this.db.prepare('INSERT INTO tasks (id,title,project,status,created_at,updated_at) VALUES (?,?,?,?,?,?)').run(task.id, task.title, task.project, task.status, task.created_at, task.updated_at); }
  updateTask(task) {
    const v3 = this.schemaVersion() >= 3;
    this.db.prepare(`UPDATE tasks SET title=?,project=?,status=?,updated_at=?${v3 ? ',deleted_at=?' : ''} WHERE id=?`)
      .run(task.title, task.project, task.status, task.updated_at, ...(v3 ? [task.deleted_at ?? null] : []), task.id);
  }

  append({ operation_id, task_id, kind, occurred_at, request_fingerprint, payload }) {
    const row = this.db.prepare('INSERT INTO task_activity (operation_id,task_id,kind,occurred_at,request_fingerprint,result_json,payload_json) VALUES (?,?,?,?,?,?,?)')
      .run(operation_id, task_id, kind, occurred_at, request_fingerprint, '{}', JSON.stringify(payload));
    return Number(row.lastInsertRowid);
  }

  saveReceipt(seq, result) { this.db.prepare('UPDATE task_activity SET result_json=? WHERE seq=?').run(JSON.stringify(result), seq); }

  /**
   * Encoded rows. Callers decode after the read transaction: in rollback-journal mode an open
   * read transaction blocks every writer's COMMIT, so JSON work must not extend it.
   */
  activity({ taskId } = {}) {
    return this.db.prepare(`SELECT * FROM task_activity ${taskId ? 'WHERE task_id=?' : ''} ORDER BY occurred_at,seq`).all(...(taskId ? [taskId] : []));
  }

  /** Encoded rows of the given kinds in [start,end) with the task's current title and project. */
  activityBetween(start, end, kinds) {
    return this.db.prepare(`SELECT a.seq,a.task_id,a.kind,a.occurred_at,a.payload_json,t.title,t.project
      FROM task_activity a JOIN tasks t ON t.id=a.task_id
      WHERE a.occurred_at>=? AND a.occurred_at<? AND a.kind IN (${kinds.map(() => '?').join(',')})
      ORDER BY a.occurred_at,a.seq`).all(start, end, ...kinds);
  }

  decodeActivity({ payload_json, result_json, ...row }) {
    return { ...row, payload: JSON.parse(payload_json), result: JSON.parse(result_json) };
  }

  async backup(destination) {
    const target = localPath(destination, 'backup destination');
    if (!existsSync(dirname(target)) || !statSync(dirname(target)).isDirectory()) fail('INVALID_PATH', 'Backup parent directory must already exist.');
    if (target === this.path || (existsSync(target) && realpathSync(target) === realpathSync(this.path))) fail('INVALID_PATH', 'Backup cannot replace the source database.');
    let reserved = false;
    try {
      const fd = openSync(target, 'wx');
      closeSync(fd);
      reserved = true;
      await backup(this.db, target);
      return { destination: target, schema_version: this.schemaVersion() };
    } catch (error) {
      if (reserved) unlinkSync(target);
      if (error.code === 'EEXIST') fail('DESTINATION_EXISTS', 'Backup destination already exists; choose a new path.', 4);
      throw publicError(error);
    }
  }
}
