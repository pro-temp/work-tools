import { git as runGit } from '../scripts/lib/worktree.mjs';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { configAction } from '../scripts/lib/config.mjs';
import { gateAction } from '../scripts/lib/gate.mjs';

export function temporary(t) {
  const root = mkdtempSync(join(tmpdir(), 'loop review '));
  const previous = process.env.CODEX_LOOP_CONFIG;
  const previousDshHome = process.env.DSH_HOME;
  const previousJevKey = process.env.TYPESAFE_API_KEY;
  delete process.env.TYPESAFE_API_KEY;
  process.env.CODEX_LOOP_CONFIG = join(root, 'config', 'config.json');
  process.env.DSH_HOME = join(root, 'dsh home');
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_LOOP_CONFIG;
    else process.env.CODEX_LOOP_CONFIG = previous;
    if (previousDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousDshHome;
    if (previousJevKey === undefined) delete process.env.TYPESAFE_API_KEY;
    else process.env.TYPESAFE_API_KEY = previousJevKey;
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

export function jevResponse(scope = 0, risk = 0) {
  const choice = (value, count) => ({ type: 'choice', choice: String(value), confidence: 0.95,
    probabilities: Object.fromEntries(Array.from({ length: count }, (_, k) => [k, Number(k === value)])) });
  const answers = { scope: choice(scope, 4), risk: choice(risk, 5) };
  for (const key of ['needs_caller_context', 'touches_auth_or_permission', 'touches_money_or_inventory',
    'touches_external_side_effect', 'touches_core_persistence_or_contract']) answers[key] = { type: 'noul', noul: 0 };
  return { model: 'jev-1.14.0', answers, usage: { input_tokens: 150, output_tokens: 12 } };
}

export async function mockJev(t) {
  const mock = { requests: [], reply: (_req, res) => res.end(JSON.stringify(jevResponse())) };
  const server = createServer(async (req, res) => {
    res.setHeader('Connection', 'close'); // PS invokes each assessment in a fresh Node process.
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    mock.requests.push({ headers: req.headers, method: req.method, body: JSON.parse(Buffer.concat(chunks)) });
    mock.reply(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  mock.endpoint = 'http://127.0.0.1:' + server.address().port + '/v1/systemone';
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  return mock;
}

export function profilePatch(home, profile = 'desktop') {
  const dir = join(home, 'profiles', profile);
  mkdirSync(dir, { recursive: true });
  return join(dir, 'cordis.patch.yml');
}

export const cli = { enabled: true, display_name: '审查', adapter: 'cli', command: process.execPath };
export const assessment = { scope: 3, risk: 3, confidence: 'high', inconclusive: false, rationale: 'Two consumers call the write path',
  watch_points: ['src/write'], high_risk_path_evidence: 'src/write:9 persists the operation' };
export const pass = { verdict: 'PASS', summary: 'checked', findings: [] };
export const change = { verdict: 'CHANGES_REQUESTED', summary: 'fix', findings: [{ severity: 'blocking', issue: 'write regression', evidence: 'caller:2', suggestion: 'restore contract' }] };

let seed;
function seedRepo() {
  if (seed) return seed;
  const dir = mkdtempSync(join(tmpdir(), 'loop git seed '));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => runGit(args, dir);
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@invalid.local');
  git('config', 'core.autocrlf', 'false');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(dir, 'tracked'), 'start\n');
  git('add', 'tracked');
  git('commit', '-qm', 'base');
  seed = dir;
  return seed;
}

export function repo(t) {
  const root = temporary(t);
  const workDir = join(root, 'work tree');
  const runDir = join(root, 'run dir');
  cpSync(seedRepo(), workDir, { recursive: true });
  mkdirSync(runDir);
  const git = (...args) => runGit(args, workDir);
  const write = (file, content) => writeFileSync(join(workDir, file), content);
  const action = (name, input = {}) => gateAction(name, { workDir, runDir, ...input });
  return { root, workDir, runDir, git, write, action };
}

export async function ready(t, settings = cli) {
  const f = repo(t);
  await configAction('set-reviewer', { reviewer: 'audit', settings });
  f.write('tracked', 'now changed\n');
  await f.action('check-config');
  const { snapshot_id } = await f.action('snapshot');
  await f.action('record-score', { assessment, snapshotId: snapshot_id });
  return { ...f, snapshotId: snapshot_id };
}
