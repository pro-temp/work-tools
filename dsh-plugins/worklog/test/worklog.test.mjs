import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('bundled Worklog core matches the pinned hashes', () => {
  const lock = JSON.parse(readFileSync(new URL('../core.lock.json', import.meta.url), 'utf8'));
  for (const [file, expected] of Object.entries(lock.files)) {
    const bytes = readFileSync(new URL('../core/' + file, import.meta.url));
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, file);
  }
});

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 21)) {
  test('Worklog database tests', { skip: 'Worklog requires Node.js 24.21 or later' });
} else {
  await import('./service.mjs');
  await import('./management.mjs');
  await import('./concurrency.mjs');
}
