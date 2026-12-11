import { createHash } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { delimiter, isAbsolute, join, posix, relative, sep } from 'node:path';
import { git, quoteGitAlternateDir } from './worktree.mjs';
import { readOptional } from './review-io.mjs';
import { compileScoreGlob } from './score-globs.mjs';
import { writeFileAtomic } from './slots.mjs';

const diffFlags = ['--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=none'];
const patchFlags = [...diffFlags, '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/'];
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function readVerifiedPatch(runDir, snapshotId) {
  const patch = readFileSync(join(runDir, 'final-diff.patch'));
  if (sha256(patch) !== snapshotId) {
    throw new Error('Stale workspace or final-diff.patch; take a new snapshot');
  }
  return patch;
}

export function verifySnapshot(workDir, runDir, state) {
  const patch = readVerifiedPatch(runDir, state.snapshot_id);
  const current = computeSnapshot(workDir, runDir, state.volume_metrics.multi_worktree, state.baseline_head);
  if (current.snapshot_id !== state.snapshot_id) {
    throw new Error('Stale workspace or final-diff.patch; take a new snapshot');
  }
  return { ...current, patch };
}

function revParseWithHead(workDir, paths = []) {
  try {
    return git(['rev-parse', ...paths, '--verify', '--quiet', 'HEAD'], workDir).split(/\r?\n/);
  } catch (error) {
    // On an unborn branch Git emits the requested paths and no HEAD line.
    if (error.status === 1) return error.stdout.split(/\r?\n/);
    throw error;
  }
}

export function captureBaseline(workDir, runDir) {
  const suffixes = ['head.txt', 'status.txt', 'cached.patch', 'diff.patch'];
  const paths = suffixes.map((s) => join(runDir, 'baseline.' + s));
  if (paths.every((p) => existsSync(p))) return { preserved: true };
  const raw = (args) => git(['--no-optional-locks', ...args], workDir, { encoding: 'buffer' });
  const bytes = [revParseWithHead(workDir)[0], raw(['-c', 'core.quotePath=false', 'status', '--porcelain=v1', '-uall']),
    raw(['diff', '--cached', ...patchFlags]), raw(['diff', ...patchFlags])];
  paths.forEach((path, i) => writeFileAtomic(path, bytes[i]));
  return { preserved: false };
}

// Porcelain v1 without -z C-quotes tabs, quotes and (by default) UTF-8 bytes.
function porcelainPath(name) {
  if (!name.startsWith('"')) return name;
  const bytes = [];
  const escapes = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  for (const match of name.slice(1, -1).matchAll(/\\([0-7]{3}|.)|[^\\]+/gs)) {
    if (!match[1]) bytes.push(Buffer.from(match[0]));
    else bytes.push(Buffer.from([match[1].length === 3 ? parseInt(match[1], 8) : escapes[match[1]]]));
  }
  return Buffer.concat(bytes).toString('utf8');
}

export function volumeScore(lines, files, multiWorktree = false) {
  if (multiWorktree || lines > 250 || files > 10) return 3;
  if (lines > 80 || files > 4) return 2;
  if (lines > 20 || files > 2) return 1;
  return 0;
}

function scopedPaths(root, excluded) {
  const paths = ['.'];
  if (excluded) {
    const p = relative(root, excluded);
    if (p && !isAbsolute(p) && p !== '..' && !p.startsWith('..' + sep)) paths.push(':(top,exclude,literal)' + p.split(sep).join('/'));
  }
  return paths;
}

function gitlinks(records, root) {
  return records.filter((s) => s.startsWith('160000 ')).map((s) => s.slice(s.indexOf('\t') + 1))
    .filter((name) => existsSync(join(root, name, '.git')) && lstatSync(join(root, name)).isDirectory());
}

// Git -z paths are opaque bytes. Use latin1 keys to join raw modes to numstat
// and to feed the exact path bytes back to update-index, including embedded tabs.
function regularPaths(raw) {
  const fields = raw.toString('latin1').split('\0');
  const regular = new Set();
  for (let i = 0; i < fields.length - 1; i += 2) {
    if (/^:(?:000000|100644|100755) (?:000000|100644|100755) /.test(fields[i])) regular.add(fields[i + 1]);
  }
  return regular;
}

function lineCounts(rows) {
  let additions = 0;
  let deletions = 0;
  for (const { added, removed } of rows) {
    if (added !== '-') { additions += Number(added); deletions += Number(removed); }
  }
  return { additions, deletions, lines: additions + deletions, files: rows.length };
}

function excludedTextRows(rows, rawModes, globs) {
  const regular = regularPaths(rawModes);
  const patterns = globs.map(compileScoreGlob);
  const excluded = [];
  let bytePatterns;
  for (const row of rows) {
    if (row.added === '-' || !regular.has(row.path)) continue;
    const bytes = Buffer.from(row.path, 'latin1');
    let label;
    if (isUtf8(bytes)) {
      label = bytes.toString();
      if (!patterns.some(re => re.test(label))) continue;
    } else {
      // POSIX permits non-UTF-8 names. Match their original bytes and use Git-style
      // octal quoting for the JSON handoff so two different names stay distinct.
      bytePatterns ??= globs.map(glob => compileScoreGlob(Buffer.from(glob).toString('latin1')));
      if (!bytePatterns.some(re => re.test(row.path))) continue;
      label = '"' + row.path.replace(/[\x00-\x1f"\\\x7f-\xff]/g, c => '\\' + c.charCodeAt(0).toString(8).padStart(3, '0')) + '"';
    }
    excluded.push({ ...row, label });
  }
  return excluded;
}

export function computeSnapshot(workDir, runDir, multiWorktree = false, originalHead, scoreGlobs = []) {
  const [top, index, realObjects, head] = revParseWithHead(workDir, [
    '--path-format=absolute', '--show-toplevel', '--git-path', 'index', '--git-path', 'objects',
  ]);
  const root = realpathSync(top);
  mkdirSync(runDir, { recursive: true });
  const archive = realpathSync(runDir);
  const runRelative = relative(root, archive).split(sep).join('/');
  if (!runRelative) throw new Error('RunDir must be separate from the Git root');
  const paths = scopedPaths(root, archive);
  const baseline = (suffix) => readOptional(join(runDir, 'baseline.' + suffix));
  const recordedHead = baseline('head.txt');
  const baseHead = recordedHead === null ? (originalHead ?? head) : recordedHead.toString().trim();
  const status = baseline('status.txt');
  const cached = baseline('cached.patch');
  const unstaged = baseline('diff.patch');
  const warnings = [];
  if ([recordedHead, status, cached, unstaged].some((b) => b !== null)
    && [recordedHead, status, cached, unstaged].includes(null)) warnings.push('Incomplete baseline. Verify attribution against the original worktree.');
  if (baseHead && !/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(baseHead)) throw new Error('Invalid baseline HEAD object ID');
  const scratch = mkdtempSync(join(archive, '.snapshot-'));
  try {
    const objects = join(scratch, 'objects');
    mkdirSync(objects);
    const env = { GIT_INDEX_FILE: join(scratch, 'index'), GIT_OBJECT_DIRECTORY: objects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: [quoteGitAlternateDir(realObjects), process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES].filter(Boolean).join(delimiter) };
    const run = (args, input) => git(['--no-optional-locks', ...args], root, { env, input, encoding: 'buffer' });
    const resetBase = () => run(['read-tree', baseHead || '--empty']);
    resetBase();
    try {
      for (const bytes of [cached, unstaged]) {
        if (!bytes?.length || (bytes.length <= 2 && !bytes.toString().trim())) continue;
        // Windows WriteAllLines persisted older git output with CRLF separators.
        const patch = bytes.subarray(0, bytes.indexOf(10)).at(-1) === 13
          ? Buffer.from(bytes.toString('latin1').replaceAll('\r\n', '\n'), 'latin1') : bytes;
        run(['apply', '--cached', '--whitespace=nowarn', '-'], patch);
      }
    } catch (error) {
      warnings.push('Cannot reconstruct saved baseline patches: ' + error.stderr.toString().trim());
      resetBase(); // Keep the full candidate diff visible for attribution.
    }
    const baseTree = run(['write-tree']).toString().trim();
    if (existsSync(index)) copyFileSync(index, env.GIT_INDEX_FILE);
    else run(['read-tree', '--empty']);
    run(['add', '-A', '--', ...paths]);
    const entries = run(['ls-files', '--stage', '-z', '--', ...paths]).toString().split('\0').filter(Boolean);
    for (const name of gitlinks(entries, root)) {
      const dir = join(root, name);
      const dirty = git(['--no-optional-locks', 'status', '--porcelain=v1', '-uall', '--ignore-submodules=none', '--', ...scopedPaths(dir, archive)], dir);
      if (dirty) warnings.push(`Uncommitted nested Git worktree ${JSON.stringify(name)}: review its source separately. SHA-256 ${workspaceFingerprint(dir, archive)}`);
    }
    const uncertain = new Set((status?.toString('utf8') ?? '').split(/\r?\n/).filter((s) => s.startsWith('?? '))
      .map((s) => porcelainPath(s.slice(3)).replace(/\/$/, ''))
      .filter((name) => name !== runRelative && !name.startsWith(runRelative + '/')));
    let unknownState = '';
    if (uncertain.size) {
      for (const name of uncertain) warnings.push(`Existing untracked path ${JSON.stringify(name)}: baseline contains no original bytes; check ownership of changes.`);
      const omitted = [];
      const records = [];
      for (const record of entries) {
        const name = record.slice(record.indexOf('\t') + 1);
        for (let p = name; p !== '.'; p = posix.dirname(p)) {
          if (uncertain.has(p)) {
            omitted.push(name);
            records.push(record);
            break;
          }
        }
      }
      if (omitted.length) run(['update-index', '--force-remove', '-z', '--stdin'], Buffer.from(omitted.join('\0') + '\0'));
      unknownState = sha256(records.join('\0'));
    }
    const args = ['--cached', baseTree, '--', ...paths];
    const patch = run(['diff', ...patchFlags, ...args]);
    // Bind excluded, unattributable content to the same reviewed artifact without exporting its bytes.
    const header = warnings.length ? Buffer.from(warnings.map((s) => '# ' + JSON.stringify(s) + '\n').join('')
      + (unknownState ? '# Unattributed paths SHA-256: ' + unknownState + '\n' : '')) : Buffer.alloc(0);
    const artifact = Buffer.concat([header, patch]);
    const result = { patch: artifact, snapshot_id: sha256(artifact), baseline_head: baseHead,
      stat: run(['diff', '--stat', ...diffFlags, ...args]).toString() };
    const rows = run(['diff', '--numstat', '-z', ...diffFlags, ...args]).toString('latin1').split('\0').slice(0, -1).map(row => {
      const first = row.indexOf('\t');
      const second = row.indexOf('\t', first + 1);
      return { added: row.slice(0, first), removed: row.slice(first + 1, second), path: row.slice(second + 1) };
    });
    const raw = lineCounts(rows);
    const metrics = { ...raw, multi_worktree: multiWorktree, attribution_warnings: warnings };
    if (scoreGlobs.length) {
      const excluded = excludedTextRows(rows, run(['diff', '--raw', '-z', ...diffFlags, ...args]), scoreGlobs);
      const counts = lineCounts(excluded);
      metrics.raw = raw;
      metrics.excluded_from_scoring = { ...counts, paths: excluded.map(row => row.label) };
      if (excluded.length) {
        for (const key of Object.keys(raw)) metrics[key] -= counts[key];
        const names = Buffer.from(excluded.map(row => row.path + '\0').join(''), 'latin1');
        const prune = () => run(['update-index', '--force-remove', '-z', '--stdin'], names);
        prune(); // The private index still contains the candidate.
        const candidate = run(['write-tree']).toString().trim();
        run(['read-tree', baseTree]);
        prune();
        const base = run(['write-tree']).toString().trim();
        const trees = [base, candidate, '--', ...paths];
        result.scorePatch = Buffer.concat([header, run(['diff', ...patchFlags, ...trees])]);
        result.scoreStat = run(['diff', '--stat', ...diffFlags, ...trees]);
      }
    }
    metrics.volume = volumeScore(metrics.lines, metrics.files, multiWorktree);
    return { ...result, volume_metrics: metrics };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function workspaceFingerprint(workDir, excluded) {
  const [root, head] = revParseWithHead(workDir, ['--show-toplevel']);
  const run = (args) => git(['--no-optional-locks', ...args], root, { encoding: 'buffer' });
  const paths = ['--', ...scopedPaths(root, excluded)];
  const digests = [head, sha256(run(['status', '--porcelain=v1', '-z', '-uall', '--ignore-submodules=none', ...paths])),
    sha256(run(['diff', ...patchFlags, ...paths])), sha256(run(['diff', '--cached', ...patchFlags, ...paths]))];
  const entries = run(['ls-files', '--stage', '-z', ...paths]).toString().split('\0');
  for (const name of gitlinks(entries, root)) digests.push(name, workspaceFingerprint(join(root, name), excluded));
  // Porcelain records only the name of an untracked file, even when its bytes change.
  for (const name of run(['ls-files', '--others', '--exclude-standard', '-z', ...paths]).toString().split('\0').filter(Boolean)) {
    const path = join(root, name);
    const st = lstatSync(path);
    // ls-files lists an untracked embedded Git repo as a directory, not as individual files.
    const digest = st.isDirectory() ? workspaceFingerprint(path, excluded) : sha256(st.isSymbolicLink() ? readlinkSync(path) : readFileSync(path));
    digests.push(name, String(st.mode), digest);
  }
  return sha256(JSON.stringify(digests));
}

export function workspaceChange(before, workDir, accountingFile) {
  try {
    return workspaceFingerprint(workDir, accountingFile) === before ? null : 'Git workspace changed during independent review';
  } catch (error) {
    return 'Could not reproduce the pre-review Git fingerprint: ' + error.message;
  }
}
