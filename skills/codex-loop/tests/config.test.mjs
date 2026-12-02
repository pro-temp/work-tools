import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { configAction, configPath, defaultGate, readConfig, selectedReviewer } from '../scripts/lib/config.mjs';
import { cli, temporary } from './fixture.mjs';

test('absent config, atomic edits, default selection, enable/disable, remove and clear', async (t) => {
  temporary(t);
  assert.equal(readConfig().configured, false);
  assert.deepEqual(readConfig().risk_gate, defaultGate);
  assert.equal(existsSync(configPath()), false);
  await Promise.all(['A', 'B'].map((id) => configAction('set-reviewer', { reviewer: id, settings: cli })));
  await configAction('set-default', { reviewer: 'B' });
  assert.equal(selectedReviewer(readConfig()), 'B');
  await configAction('disable-reviewer', { reviewer: 'B' });
  assert.equal(selectedReviewer(readConfig()), 'A');
  await configAction('enable-reviewer', { reviewer: 'B' });
  assert.equal(selectedReviewer(readConfig()), 'B');
  await configAction('remove-reviewer', { reviewer: 'B' });
  assert.equal(readConfig().third_party_reviewers.default, null);
  await configAction('set-gate', { gate: { threshold: 0, high_risk_floor: 4 } });
  assert.deepEqual(readConfig().risk_gate, { ...defaultGate, threshold: 0, high_risk_floor: 4 });
  assert.equal((await configAction('doctor', {})).ok, true);
  await configAction('clear', {});
  assert.equal(existsSync(configPath()), false);
});

test('invalid input never destroys the last good config; corrupt config fails closed', async (t) => {
  temporary(t);
  await configAction('set-gate', { gate: { threshold: 10 } });
  const good = readFileSync(configPath(), 'utf8');
  for (const gate of [{ threshold: 11 }, { high_risk_floor: -1 }, { typo: 3 }, { enabled: 'no' }]) {
    await assert.rejects(configAction('set-gate', { gate }));
  }
  for (const bad of [{ ...cli, adapter: 'unknown' }, { ...cli, extra_env: { SECRET: 12 } }, { ...cli, timeout_sec: 0 },
    { ...cli, prompt_delivery: 'arg_file', args_template: [] }, { ...cli, enabled: 1 }, { ...cli, adapter: 'mcp' }]) {
    await assert.rejects(configAction('set-reviewer', { reviewer: 'x', settings: bad }));
  }
  assert.equal(readFileSync(configPath(), 'utf8'), good);
  for (const raw of ['{', '{"version":2}', '[]']) {
    writeFileSync(configPath(), raw);
    assert.throws(readConfig, /Invalid config/);
    await assert.rejects(configAction('set-gate', { gate: { threshold: 6 } }));
    assert.equal(readFileSync(configPath(), 'utf8'), raw);
  }
});

test('doctor locates a patch relative to config and reports missing executables and patches', async (t) => {
  const root = temporary(t);
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(join(dirname(configPath()), 'preset.json'), '{}');
  await configAction('set-reviewer', { reviewer: 'x', settings: { ...cli, adapter: 'dsh-headless', patch_file: 'preset.json' } });
  assert.equal((await configAction('doctor', {})).ok, true);
  await configAction('set-reviewer', { reviewer: 'x', settings: { ...cli, command: join(root, 'missing'), patch_file: 'absent.json' } });
  const result = await configAction('doctor', {});
  assert.equal(result.ok, false);
  assert.equal(result.reviewers[0].command, null);
  assert.equal(result.reminders.length > 0, true);
});

test('dsh-headless without a command resolves the PATH executable without running it', async (t) => {
  const root = temporary(t);
  const path = join(root, process.platform === 'win32' ? 'dsh.cmd' : 'dsh');
  writeFileSync(path, 'mock executable', { mode: 0o755 });
  const original = process.env.PATH;
  process.env.PATH = root;
  t.after(() => { process.env.PATH = original; });
  await configAction('set-reviewer', { reviewer: 'dsh', settings: { enabled: true, display_name: 'DSH', adapter: 'dsh-headless' } });
  const doctor = await configAction('doctor', {});
  assert.equal(doctor.ok, true);
  assert.equal(doctor.reviewers[0].command.toLowerCase(), path.toLowerCase());
});

test('disabled adapter slots can be saved before wiring the executable or MCP tool', async (t) => {
  temporary(t);
  for (const adapter of ['cli', 'mcp']) {
    await configAction('set-reviewer', { reviewer: adapter, settings: { enabled: false, display_name: '待接入', adapter } });
    await assert.rejects(configAction('enable-reviewer', { reviewer: adapter }));
  }
  assert.equal(selectedReviewer(readConfig()), null);
  const result = await configAction('doctor', {});
  assert.equal(result.ok, true);
  assert.ok(result.reviewers.every((r) => !r.available));
});
