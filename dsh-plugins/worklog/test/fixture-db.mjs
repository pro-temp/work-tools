import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initialize } from '../core/storage.mjs';

// Model the missing columns and tables of older ledgers on a fresh, empty test database.
export function initializeFixture(directory, version = 3) {
  const result = initialize(directory);
  assert.equal(result.initialized, true);
  if (version === 3) return;
  assert.ok(version === 1 || version === 2);
  const db = new DatabaseSync(result.database);
  try {
    db.exec('ALTER TABLE tasks DROP COLUMN deleted_at');
    if (version === 1) db.exec('DROP TABLE source_tasks; DROP TABLE source_imports');
    db.exec('PRAGMA user_version = ' + version);
  } finally {
    db.close();
  }
}
