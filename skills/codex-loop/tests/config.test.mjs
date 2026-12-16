import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { configAction, configPath, DEFAULT_MAX_CONCURRENCY, defaultGate, readConfig, selectedReviewer } from '../scripts/lib/config.mjs';
import { gateAction } from '../scripts/lib/gate.mjs';
import { compileScoreGlob } from '../scripts/lib/score-globs.mjs';
import { readDshPatches } from '../scripts/lib/adapters/dsh-headless.mjs';
import { cli, mockJev, profilePatch, temporary } from './fixture.mjs';

test('score exclusions require a POSIX directory or filename anchor', async t => {
  temporary(t);
  const set = rules => configAction('set-gate', { gate: { score_exclude_globs: rules } });
  for (const rules of [null, 'tests/**', {}, [1], ...['', ' ', 'src/te st/*.java', 'x\0y', 'src\\test', '/tests/**',
    'C:/tests/**', 'c:tests/**', './tests/*', '**/../tests/*', 'tests//*.go', 'tests/', '*', '**', '**/*', '**/*.*',
    '*.java', '**/*.java', '*/**', '?*/**/?.java', '**/.*', '**/*..java'].map(rule => [rule])]) {
    await assert.rejects(set(rules), /score_exclude_globs/);
  }
  const rules = ['**/src/test/**/*.java', '**/*.Tests/**/*.cs', '**/*.Tests.cs', '**/*_test.go', '*Test.java', 'tests/**',
    'q?/A+(1).js', 'constructor', 'src/main/resources/static/**'];
  await set(rules);
  assert.deepEqual((await configAction('show', {})).risk_gate.score_exclude_globs, rules);
  const [java, cs, csFile, go, name, tests, question, literal, assets] = rules.map(compileScoreGlob);
  for (const path of ['src/test/A.java', 'src/test/java/A.java', 'orders/src/test/java/A.java']) assert.ok(java.test(path));
  for (const path of ['Src/test/A.java', 'prefixsrc/test/A.java', 'src/test/A.JAVA', 'src/test/A.java\n']) assert.ok(!java.test(path));
  assert.ok(cs.test('Orders.Tests/sub/审查.cs') && !cs.test('OrdersXTests/main.cs'));
  assert.ok(csFile.test('orders/OrderService.Tests.cs') && !csFile.test('orders/OrderService.cs'));
  assert.ok(go.test('module/handlers_test.go') && !go.test('test.go'));
  assert.ok(name.test('ATest.java') && !name.test('src/ATest.java'));
  assert.ok(tests.test('tests/a/b.js'));
  assert.ok(question.test('q验/A+(1).js') && !question.test('q//A+(1).js'));
  assert.ok(literal.test('constructor'));
  assert.ok(assets.test('src/main/resources/static/a.js'));
  assert.ok(assets.test('src/main/resources/static/fonts/ui.woff'));
  assert.ok(!assets.test('layout/default/src/main/resources/static/a.js'));
  assert.ok(!assets.test('src/main/resources/Static/a.js'));
  await set([]);
  assert.deepEqual(readConfig().risk_gate.score_exclude_globs, []);
});

test('Jev is opt-in, validated on disk, redacted in show and diagnosed offline', async t => {
  temporary(t);
  const mock = await mockJev(t);
  const set = gate => configAction('set-gate', { gate });
  await set({});
  assert.deepEqual(JSON.parse(readFileSync(configPath())).risk_gate, defaultGate);
  for (const gate of [{ assessor_provider: null }, { assessor_provider: 'jev' }, { jev_model: ' ' },
    { jev_api_key: '' }, { jev_api_key: 42 }, { jev_endpoint: '' }, { jev_endpoint: 'http://example.test' },
    { jev_endpoint: 'file:///localhost' }, { jev_endpoint: 'http://localhost.example.test' },
    { jev_timeout_sec: 0 }, { jev_timeout_sec: 1.2 }, { jev_timeout_sec: 2147484 }, { jev_long_context: 'true' }]) {
    await assert.rejects(set(gate), /Invalid/);
  }
  for (const endpoint of ['https://example.test', 'http://localhost:8080', 'http://[::1]:8000', mock.endpoint]) {
    await set({ jev_endpoint: endpoint });
  }
  await set({ assessor_provider: 'typesafe', jev_timeout_sec: 2147483, jev_api_key: null });
  const missing = await configAction('doctor', {});
  assert.equal(missing.ok, true);
  assert.deepEqual(missing.assessor, { provider: 'typesafe', model: 'jev-1.14.0', api_key_source: null,
    configured: false, available: false, fallback: 'subagent' });
  assert.match(missing.reminders.join(' '), /退回.*子代理/);
  process.env.TYPESAFE_API_KEY = 'from-environment';
  assert.equal((await configAction('doctor', {})).assessor.api_key_source, 'env');
  await set({ jev_model: 'jev-latest', jev_long_context: true, jev_api_key: 'from-config' });
  await configAction('set-reviewer', { reviewer: 'a', settings: { ...cli, extra_env: { TYPESAFE_API_KEY: 'from-reviewer' } } });
  await set({ threshold: 7 });
  const show = await configAction('show', {});
  const doctor = await configAction('doctor', {});
  assert.equal(show.risk_gate.jev_api_key, '[REDACTED]');
  assert.equal(doctor.assessor.api_key_source, 'config');
  assert.equal(doctor.assessor.available, true);
  assert.equal(doctor.assessor.model, 'jev-latest');
  assert.doesNotMatch(JSON.stringify({ show, doctor }), /from-(config|environment|reviewer)/);
  assert.equal(readConfig().risk_gate.jev_api_key, 'from-config');
  assert.equal(mock.requests.length, 0);
  writeFileSync(configPath(), '{"risk_gate":{"jev_api_key":fixture-secret}}');
  for (const action of ['show', 'doctor']) {
    await assert.rejects(configAction(action, {}), { message: `Invalid config ${configPath()}: Invalid JSON` });
  }
});

test('masked Jev keys cannot be written back or used from a manually edited config', async t => {
  temporary(t);
  await configAction('set-gate', { gate: { jev_api_key: 'from-gate' } });
  await configAction('set-reviewer', { reviewer: 'audit', settings: { ...cli,
    extra_env: { TypeSafe_Api_Key: 'from-reviewer', OTHER: '[REDACTED]', EMPTY: '' } } });
  const good = readFileSync(configPath());
  const show = await configAction('show', {});
  const reviewer = show.third_party_reviewers.reviewers.audit;
  assert.deepEqual(reviewer.extra_env, { TypeSafe_Api_Key: '[REDACTED]', OTHER: '[REDACTED]', EMPTY: '' });
  const gateError = /risk_gate\.jev_api_key.*\[REDACTED\].*real key.*null/;
  const reviewerError = /audit\.extra_env\.TypeSafe_Api_Key.*\[REDACTED\].*real key/;
  await assert.rejects(configAction('set-gate', { gate: show.risk_gate }), gateError);
  assert.deepEqual(readFileSync(configPath()), good);
  await assert.rejects(configAction('set-reviewer', { reviewer: 'audit', settings: reviewer }), reviewerError);
  assert.deepEqual(readFileSync(configPath()), good);

  const disk = JSON.parse(good);
  for (const [config, error] of [
    [{ ...disk, risk_gate: show.risk_gate }, gateError],
    [{ ...disk, third_party_reviewers: show.third_party_reviewers }, reviewerError],
  ]) {
    writeFileSync(configPath(), JSON.stringify(config));
    assert.throws(readConfig, error);
    for (const action of ['show', 'doctor']) await assert.rejects(configAction(action, {}), error);
  }
});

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

test('sync_profile accepts one safe profile name, null or omission', async (t) => {
  temporary(t);
  const dsh = { ...cli, adapter: 'dsh-headless' };
  const set = (settings) => configAction('set-reviewer', { reviewer: 'dsh', settings });
  for (const settings of [dsh, { ...dsh, sync_profile: null }, { ...dsh, sync_profile: 'dev-1.team_A' }]) {
    await set(settings);
    assert.deepEqual(readConfig().third_party_reviewers.reviewers.dsh, settings);
  }
  for (const sync_profile of [42, false, {}, '', ' ', '.', '..', '../desktop', 'a/b', 'a\\b', 'C:desktop', 'x#', 'desktop\n']) {
    await assert.rejects(set({ ...dsh, sync_profile }), /invalid sync_profile/);
  }
});

test('doctor checks the selected profile, resolves home precedence and only exposes review metadata', async (t) => {
  const root = temporary(t);
  const inherited = profilePatch(process.env.DSH_HOME);
  writeFileSync(inherited, '- id: agent-default-model\n  config:\n    model: inherited\n');
  const home = join(root, 'extra home');
  const sync = profilePatch(home);
  const settings = { ...cli, adapter: 'dsh-headless', sync_profile: 'desktop',
    extra_env: { DSH_HOME: home, CREDENTIAL: 'private-env-value' } };
  const set = () => configAction('set-reviewer', { reviewer: 'dsh', settings });
  const doctor = () => configAction('doctor', {});
  await set();
  const missing = await doctor();
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.reviewers[0], { id: 'dsh', enabled: true, adapter: 'dsh-headless', command: cli.command, patch: null,
    sync_profile: 'desktop', sync_patch: sync, model: null, effort: null, available: false });
  writeFileSync(sync, "- id: 'agent-default-model' # selection\n  config:\n    provider: magpie\n    model: 'desk #1'\n    reasoningEffort: max\n"
    + '- id: llm-pi-ai\n  config:\n    apiKey: private-provider-value\n');
  const found = await doctor();
  assert.equal(found.ok, true);
  assert.deepEqual(found.reviewers[0], { ...missing.reviewers[0], model: 'desk #1', effort: 'max', available: true });
  assert.doesNotMatch(JSON.stringify(found), /private-env-value|private-provider-value|extra_env/);
  writeFileSync(join(home, 'cordis.patch.yml'), '- id: agent-default-model\n  config:\n    model: home\n');
  assert.deepEqual((await doctor()).reviewers[0], { ...found.reviewers[0], model: 'home', effort: null });
  settings.patch_file = 'review.yml';
  await set();
  assert.equal((await doctor()).reviewers[0].available, false);
  writeFileSync(join(dirname(configPath()), settings.patch_file), '- id: agent-default-model\n  config:\n    model: pinned\n');
  assert.equal((await doctor()).reviewers[0].model, 'pinned');
  settings.extra_env.DSH_HOME = '  ';
  settings.patch_file = null;
  await set();
  const parent = (await doctor()).reviewers[0];
  assert.equal(parent.sync_patch, inherited);
  assert.equal(parent.model, 'inherited');
});

test('home-only LLM rows support quoted YAML scalars and Cordis name assertions', (t) => {
  temporary(t);
  const home = process.env.DSH_HOME;
  writeFileSync(profilePatch(home), '[]\n');
  const selection = '- "id": "agent-default-model" # home\n'
    + '  config: {provider: \'magpie\'\'s route\', model: "m\\x23,1", reasoningEffort: max}\n';
  writeFileSync(join(home, 'cordis.patch.yml'), selection
    + '- id: agent-default-model\n  name: other-package\n  config: {model: ignored}\n'
    + '- id: agent-default-model\n  insert:\n    - id: local-tool\n');
  const { provider, model, effort, overlay } = readDshPatches({ sync_profile: 'desktop' }, null);
  assert.deepEqual([provider, model, effort], ["magpie's route", 'm#,1', 'max']);
  assert.equal(overlay, selection);
});

test('display metadata reads wrapped and block YAML strings', (t) => {
  temporary(t);
  writeFileSync(profilePatch(process.env.DSH_HOME), "- id: 'agent-default-model'\n\n"
    + '  config:\n    provider: |-\n      magpie\n    model: a long provider-owned\n      model identifier\n'
    + '    reasoningEffort: >- # picker selection\n      high\n');
  const { model, effort } = readDshPatches({ sync_profile: 'desktop' }, null);
  assert.deepEqual([model, effort], ['a long provider-owned model identifier', 'high']);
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

test('v1 cross-adapter fields retain validation and doctor checks', async (t) => {
  temporary(t);
  const settings = { ...cli, patch_file: 'audit.yml', sync_profile: 'desktop', server_name: 'unused' };
  const set = (r) => configAction('set-reviewer', { reviewer: 'audit', settings: r });
  await set(settings);
  assert.equal((await configAction('doctor', {})).ok, false);
  writeFileSync(join(dirname(configPath()), 'audit.yml'), '');
  assert.equal((await configAction('doctor', {})).ok, true);
  await assert.rejects(set({ ...settings, sync_profile: '../desktop' }), /invalid sync_profile/);
  await assert.rejects(set({ ...settings, server_name: null }), /invalid server_name/);
});

test('CLI bindings require a nonempty argument group with the matching placeholder', async (t) => {
  temporary(t);
  const set = settings => configAction('set-reviewer', { reviewer: 'audit', settings });
  for (const key of ['model', 'effort']) {
    const field = key + '_args';
    for (const value of [null, 'flag', [], [''], ['flag'], [42, `{${key}}`], [`{${key}}`, ' ']]) {
      await assert.rejects(set({ ...cli, [field]: value }), new RegExp(field));
    }
    const binding = { [field]: [`--${key}={${key}}`] };
    await set({ ...cli, ...binding });
    for (const adapter of ['dsh-headless', 'mcp']) {
      await assert.rejects(set({ ...cli, enabled: false, adapter, ...binding }), new RegExp('Unknown .*' + field));
    }
  }
});

test('max_concurrency defaults to 4, preserves omitted v1 configs, and validates set-concurrency', async (t) => {
  temporary(t);
  assert.equal(DEFAULT_MAX_CONCURRENCY, 4);
  assert.equal(readConfig().max_concurrency, 4);
  mkdirSync(dirname(configPath()), { recursive: true });
  writeFileSync(configPath(), JSON.stringify({
    version: 1,
    risk_gate: defaultGate,
    third_party_reviewers: { default: null, reviewers: {} },
  }));
  assert.equal(readConfig().max_concurrency, 4);
  assert.equal((await configAction('doctor', {})).max_concurrency, 4);

  await configAction('set-concurrency', { max_concurrency: 6 });
  assert.equal(readConfig().max_concurrency, 6);
  assert.equal((await configAction('doctor', {})).max_concurrency, 6);
  assert.equal((await gateAction('check-config', {})).should_skip, true);

  const good = readFileSync(configPath(), 'utf8');
  for (const bad of [undefined, null, 0, -1, 1.5, '6', true]) {
    await assert.rejects(configAction('set-concurrency', { max_concurrency: bad }), /Invalid max_concurrency/);
  }
  assert.equal(readFileSync(configPath(), 'utf8'), good);

  writeFileSync(configPath(), JSON.stringify({
    version: 1,
    max_concurrency: 0,
    risk_gate: defaultGate,
    third_party_reviewers: { default: null, reviewers: {} },
  }));
  assert.throws(readConfig, /Invalid max_concurrency/);
});
