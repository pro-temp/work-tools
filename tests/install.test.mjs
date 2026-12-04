import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

const installer = join(import.meta.dirname, '../scripts/install.ps1');

function profile(t) {
  const runtime = mkdtempSync(join(tmpdir(), 'work-tools profile '));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  const dir = join(runtime, 'target');
  mkdirSync(dir);
  function run(...args) {
    // pwsh writes StartupProfileData-NonInteractive before invoking the script.
    const command = '$env:USERPROFILE = $env:INSTALL_TARGET\n& $env:INSTALL_SCRIPT ' + args.join(' ') + '\nexit $LASTEXITCODE';
    const child = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', command], {
      env: { ...process.env, USERPROFILE: runtime, HOME: runtime, INSTALL_TARGET: dir, INSTALL_SCRIPT: installer },
      encoding: 'utf8', windowsHide: true,
    });
    assert.ifError(child.error);
    assert.equal(child.stderr, '');
    return child;
  }
  function install(withCodex = true) {
    mkdirSync(join(dir, '.gemini/config'), { recursive: true });
    if (withCodex) mkdirSync(join(dir, '.codex'));
    const result = run();
    assert.equal(result.status, 0, result.stdout);
  }
  return { dir, run, install };
}

test('all managed links including optional clients pass with identical Check and Status output', (t) => {
  const { run, install } = profile(t);
  install();
  const check = run('-Check');
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /\[Linked\s*\] rule:codex\/AGENTS.md/);
  assert.match(check.stdout, /\[Linked\s*\] agy-plugin:next-step-advisor/);
  assert.ok(check.stdout.trim().split(/\r?\n/).every(line => line.startsWith('[Linked')));
  const status = run('-Status');
  assert.equal(status.stdout, check.stdout);
  assert.equal(status.status, 0);
});

test('missing links fail Check, remain informational in Status, and create no directories', (t) => {
  const { dir, run } = profile(t);
  const check = run('-Check');
  assert.equal(check.status, 1);
  assert.match(check.stdout, /\[Missing\s*\] skill:codex-loop \(gemini\)/);
  assert.match(check.stdout, /\[Missing\s*\] rule:antigravity/);
  assert.doesNotMatch(check.stdout, /rule:(codex|gemini)\//);
  assert.equal(run('-Status').status, 0);
  assert.deepEqual(readdirSync(dir), []);
});

test('Check reports a link to an existing wrong directory without replacing it', (t) => {
  const { dir, install, run } = profile(t);
  install();
  const link = join(dir, '.agents/skills/instruction-audit');
  const other = join(dir, 'other');
  mkdirSync(other);
  unlinkSync(link);
  symlinkSync(other, link, 'dir');
  const before = readlinkSync(link);
  const check = run('-Check');
  assert.equal(check.status, 1);
  assert.match(check.stdout, /\[WrongLink\s*\] skill:instruction-audit .* -> .*other/);
  assert.equal(readlinkSync(link), before);
});

test('Check preserves user files and never creates backups for a RealItem', (t) => {
  const { dir, install, run } = profile(t);
  install();
  const real = join(dir, '.agents/skills/instruction-audit');
  unlinkSync(real);
  mkdirSync(real);
  const file = join(real, 'user.txt');
  writeFileSync(file, 'personal content');
  const before = lstatSync(file);
  const check = run('-Check');
  assert.equal(check.status, 1);
  assert.match(check.stdout, /\[RealItem\s*\] skill:instruction-audit/);
  assert.equal(lstatSync(real).isSymbolicLink(), false);
  assert.deepEqual(readdirSync(real), ['user.txt']);
  assert.equal(readFileSync(file, 'utf8'), 'personal content');
  assert.equal(lstatSync(file).mtimeMs, before.mtimeMs);
  assert.equal(existsSync(join(dir, '.work-tools-backups')), false);
});

test('Check accepts the two-hop bridge, ignores private skills, retired plugins and absent clients', (t) => {
  const { dir, install, run } = profile(t);
  install(false);
  const bridge = join(dir, '.agents/skills/codex-loop');
  const middle = join(dir, '.gemini/config/skills/codex-loop');
  assert.equal(resolve(readlinkSync(bridge)), middle);
  assert.ok(lstatSync(middle).isSymbolicLink());
  const privateDir = join(dir, '.agents/skills/private');
  const retired = join(dir, '.gemini/config/plugins/shared-agent-skills');
  for (const path of [privateDir, retired]) {
    mkdirSync(path);
    writeFileSync(join(path, 'user.txt'), 'keep');
  }
  const check = run('-Check');
  assert.equal(check.status, 0, check.stdout);
  assert.match(check.stdout, /\[Linked\s*\] skill:codex-loop \(agents bridge\)/);
  assert.doesNotMatch(check.stdout, /private|shared-agent-skills|rule:codex\//);
  for (const path of [privateDir, retired]) assert.equal(readFileSync(join(path, 'user.txt'), 'utf8'), 'keep');
  assert.equal(existsSync(join(dir, '.codex')), false);
});

test('Check handles trailing-separator targets, relative symlinks, and rejects HardLinks as RealItem', (t) => {
  const { dir, install, run } = profile(t);
  install();
  // 1. Trailing backslash on directory link target
  const skillLink = join(dir, '.agents/skills/usage-query');
  const skillTarget = readlinkSync(skillLink).replace(/[\\/]+$/, '') + '\\';
  unlinkSync(skillLink);
  symlinkSync(skillTarget, skillLink, 'dir');
  // 2. Relative symlink target for secondary link
  const codexLink = join(dir, '.codex/AGENTS.md');
  unlinkSync(codexLink);
  symlinkSync('..\\.agents\\AGENTS.md', codexLink, 'file');
  const pass = run('-Check');
  assert.equal(pass.status, 0, pass.stdout);
  // 3. HardLink on a managed file must be reported as RealItem, not Linked
  const agentsLink = join(dir, '.agents/AGENTS.md');
  const realTarget = readlinkSync(agentsLink);
  unlinkSync(agentsLink);
  const hardlink = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `New-Item -ItemType HardLink -Path '${agentsLink}' -Target '${realTarget}' | Out-Null`], { encoding: 'utf8' });
  if (hardlink.status === 0) {
    const fail = run('-Check');
    assert.equal(fail.status, 1, fail.stdout);
    assert.match(fail.stdout, /\[RealItem\s*\] rule:agents\/AGENTS\.md/);
  }
});
