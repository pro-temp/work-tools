import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { initializeFixture } from './fixture-db.mjs';
import { createWorklogService } from '../service.mjs';
import { fixturePrefix, marker, markerName } from '../synthetic.mjs';

export function fixture(t, version = 3) {
  const directory = mkdtempSync(join(tmpdir(), fixturePrefix));
  const services = [];
  const diagnostics = [];
  t.after(async () => {
    await Promise.all(services.map(service => service.close()));
    const actual = realpathSync(directory);
    assert.equal(dirname(actual), realpathSync(tmpdir()));
    assert.ok(basename(actual).startsWith(fixturePrefix));
    rmSync(actual, { recursive: true, force: true });
  });
  initializeFixture(directory, version);
  writeFileSync(join(directory, markerName), JSON.stringify(marker));
  const service = createWorklogService(directory, code => diagnostics.push(code), { syntheticOnly: true });
  services.push(service);
  return { directory, service, diagnostics };
}
