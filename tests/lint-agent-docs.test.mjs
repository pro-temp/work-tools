import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { checkContract, frontmatter, relativeLinks } from '../scripts/lint-agent-docs.mjs';
import { validateHandoff } from '../skills/codex-loop/scripts/lib/schema-validate.mjs';

const root = resolve(import.meta.dirname, '..');
const lint = 'scripts/lint-agent-docs.mjs';
const contract = 'skills/codex-loop/references/codex-handoff.schema.json';
const schema = JSON.parse(readFileSync(join(root, contract), 'utf8'));

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'agent docs '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function run(script, args, home) {
  const child = spawnSync(process.execPath, [script, ...args], {
    env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: 'utf8', windowsHide: true,
  });
  assert.ifError(child.error);
  return child;
}

const header = description => '---\nname: example\ndescription: ' + description + '\n---\n';

test('frontmatter rejects invalid YAML and accepts quoted colons, comments and block descriptions', () => {
  for (const bad of ['fix: broken', 'notes ending:', "'unfinished", '"unfinished', 'ok\nname: second', 'ok\nbad key', 'ok\n  invalid: extra']) {
    assert.throws(() => frontmatter(header(bad)), /YAML/);
  }
  assert.throws(() => frontmatter('title\n' + header('fine')), /delimiters/);
  assert.throws(() => frontmatter('---\nname: example'), /delimiters/);
  for (const quoted of ['"fix: broken" # note', "'fix: broken'"]) {
    assert.equal(frontmatter(header(quoted)).get('description'), 'fix: broken');
  }
  assert.equal(frontmatter(header("'it''s fine'")).get('description'), "it's fine");
  assert.equal(frontmatter(header('>- # comment\n  first\n  fix: next')).get('description'), 'first fix: next');
  assert.equal(frontmatter(header('>-\n  a\n  b\n\n  c\n    indented')).get('description'), 'a b\nc\n  indented');
  assert.equal(frontmatter(header('|\n  first\n  next')).get('description'), 'first\nnext\n');
  assert.equal(frontmatter(header('use https://example.com # note')).get('description'), 'use https://example.com');
});

test('relative destinations include images and references, omit code and external URLs', () => {
  const source = [
    '[doc](one.md#top "title") ![image](<img%20one.png>) [two](sub/(v1).md?raw)',
    '[guide]: ../guide.md "Guide"', '[unrelated](https://example.com) [top](#top)',
    'inline \x60[fake](no.md)\x60', '~~~~js', '[bad](no.md)', '~~~', '[bad](still-no.md)', '~~~~',
    '\x60\x60\x60\x60', '\x60\x60\x60', '[bad](no.md)', '\x60\x60\x60\x60', '[end](end.md)',
  ];
  assert.deepEqual(relativeLinks(source.join('\n')), ['one.md', 'img one.png', 'sub/(v1).md', '../guide.md', 'end.md']);
});

test('handoff checks detect schema and validator drift independently', () => {
  checkContract(schema);
  for (const change of [s => s.required.pop(), s => s.properties.status.enum.push('paused')]) {
    const changed = structuredClone(schema);
    change(changed);
    assert.throws(() => checkContract(changed), /required|enum/);
  }
  assert.throws(() => checkContract(schema, (v, s) => v.status === 'needs_input' ? { valid: true } : validateHandoff(v, s)), /branch/);
  assert.throws(() => checkContract(schema, (v, s) => !('summary' in v) ? { valid: true } : validateHandoff(v, s)), /missing summary/);
  assert.throws(() => checkContract(schema, (v, s) => v.status === 'unknown' ? { valid: true } : validateHandoff(v, s)), /unknown status/);
});

test('offline CLI checks hidden Markdown, file targets and UTF-8 rule/description budgets', (t) => {
  const dir = temporary(t);
  for (const file of [lint, 'scripts/test-all.mjs', contract, 'skills/codex-loop/scripts/lib/schema-validate.mjs', 'skills/codex-loop/scripts/lib/slots.mjs']) {
    cpSync(join(root, file), join(dir, file));
  }
  const write = (name, value) => {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, value);
  };
  const desc = '前'.repeat(60);
  const feature = 'skills/frontend-web-platform-guidance/SKILL.md';
  const putSkill = text => write(feature, header(text).replace('name: example', 'name: frontend-web-platform-guidance'));
  putSkill(desc);
  const rule = 'agy-plugins/next-step-advisor/rules/AGENTS.md';
  write(rule, 'a'.repeat(1400));
  write('.github/README.md', '[guide](../' + feature + ')\n~~~\n[ignore](missing.md)\n~~~');
  const check = () => run(join(dir, lint), [], dir);
  const pass = check();
  assert.equal(pass.status, 0, pass.stderr);
  assert.match(pass.stdout, /180\/180 B/);
  assert.match(pass.stdout, /1400\/1400 B/);
  putSkill(desc + 'a');
  write(rule, 'a'.repeat(1401));
  write('.github/README.md', '[guide](missing.md#top)');
  const fail = check();
  assert.equal(fail.status, 1);
  assert.match(fail.stderr, /frontend-web-platform-guidance.*budget/);
  assert.match(fail.stderr, /next-step-advisor.*budget/);
  assert.match(fail.stderr, /\.github\/README.md.*missing.md/);
});

test('extra skills include mounted directories and report YAML, name, empty and over-budget descriptions', (t) => {
  const dir = temporary(t);
  const extra = join(dir, 'extra');
  const actual = join(dir, 'external');
  mkdirSync(extra);
  mkdirSync(actual);
  symlinkSync(actual, join(extra, 'example'), 'dir');
  const file = join(actual, 'SKILL.md');
  const check = () => run(join(root, lint), ['--extra-skill-dir', extra], dir);
  writeFileSync(file, header('a'.repeat(500)));
  const good = check();
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /500\/500 B/);
  for (const [doc, reason] of [
    [header('fix: invalid'), /YAML/], [header('ok').replace('name: example', 'name: other'), /directory/],
    [header("''"), /nonempty/], [header('null'), /nonempty/], [header('界'.repeat(167)), /budget/],
  ]) {
    writeFileSync(file, doc);
    const bad = check();
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, reason);
  }
  assert.equal(run(join(root, lint), ['--extra-skill-dir', join(extra, 'example')], dir).status, 1);
});

test('host check respects explicit AGY plugin enablement and propagates install failures', (t) => {
  const dir = temporary(t);
  const config = join(dir, '.gemini/config');
  mkdirSync(config, { recursive: true });
  const env = { ...process.env, USERPROFILE: dir, HOME: dir };
  const setup = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(root, 'scripts/install.ps1')], { env, encoding: 'utf8' });
  assert.equal(setup.status, 0, setup.stderr);
  const host = () => run(join(root, lint), ['--check-host'], dir);
  const configure = value => writeFileSync(join(config, 'config.json'), JSON.stringify({ plugins: { 'modern-web-guidance-plugin': value } }));
  configure({ enabled: false });
  assert.equal(host().status, 0);
  configure({ installedFrom: { id: 'antigravity-plugins-official/plugin/modern-web-guidance-plugin' } });
  assert.equal(host().status, 1);
  configure({ enabled: true });
  assert.equal(run(join(root, lint), [], dir).status, 0);
  const both = host();
  assert.equal(both.status, 1);
  assert.match(both.stderr, /modern-web-guidance-plugin and frontend-web-platform-guidance/);
  configure({ enabled: false });
  rmSync(join(dir, '.agents/AGENTS.md'));
  const missing = host();
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /Missing\s*\] rule:agents/);
});
