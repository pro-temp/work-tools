import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath, pathToFileURL } from 'node:url';
import zlib from 'node:zlib';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_TURN_ID_RE = /^[a-z0-9-]+$/i;
const REVIEW_FILE_RE = /^third-party-review-[1-9]\d*\.json$/;
const REVIEW_LOG_RE = /^third-party-review-[1-9]\d*\.log$/;
const DESKTOP_TURN_RE = /^desktop-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})-(\d+)$/i;
const MAX_INLINE_OUTPUT_CHARS = 200_000;
const DEFAULT_RAW_LIMIT_BYTES = 512 * 1024;
const MAX_RAW_LIMIT_BYTES = 2 * 1024 * 1024;
const MAX_BRAIN_CONVERSATIONS_SCAN = 25;
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

const INJECTED_USER_PREFIXES = [
  '<environment_context>',
  '<INSTRUCTIONS>',
  '<permissions instructions>',
  '<collaboration_mode>',
  '<skills_instructions>',
  '<user_instructions>',
];

// A full index currently spans more JSON files than the old shared 256-entry cache.
const indexCache = new Map();
const statusJsonCache = new Map();
const gateIndexCache = new Map(); // Only list and batch metadata, never raw review output.
const gateDetailCache = new Map();
const eventsStreamCache = new Map(); // path -> { offset, size, mtimeMs, partialLine, decoder, state }
const rolloutCache = new Map(); // path -> last complete snapshot and optional plain JSONL cursor
const rolloutReads = new Map();
const rolloutPathIndexCache = new Map(); // sid -> { path, checkedAt }
const runRegistry = new Map(); // runId -> discovered entry
const BATCH_GATE_SEARCH = Symbol('batch gate search'); // keep discovery roots off the wire

function setBounded(map, key, value, maxEntries) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

export function findAppDataDir() {
  const dataDir = process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR;
  if (dataDir) {
    for (let d = dataDir; d !== dirname(d); d = dirname(d)) {
      if (basename(d) === 'sidecar_data') return dirname(d);
    }
  }
  if (process.env.ANTIGRAVITY_APP_DATA_DIR) {
    return process.env.ANTIGRAVITY_APP_DATA_DIR;
  }
  return join(homedir(), '.gemini', 'antigravity');
}

function getCodexSessionRoots() {
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  return [join(codexHome, 'sessions'), join(codexHome, 'archived_sessions')];
}

export function uriToLocalPath(uri) {
  if (!uri || typeof uri !== 'string') return '';
  const trimmed = uri.trim();
  if (!trimmed) return '';
  if (/^file:/i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return '';
    }
  }
  return resolve(trimmed);
}

export function toSafeFileUri(filePath, workDir) {
  if (!filePath || typeof filePath !== 'string') return '';
  const trimmed = filePath.trim();
  if (!trimmed) return '';
  try {
    const abs = isAbsolute(trimmed) ? trimmed : (workDir ? resolve(workDir, trimmed) : '');
    if (!abs) return '';
    return pathToFileURL(abs).href;
  } catch {
    return '';
  }
}

function normPath(p) {
  if (!p || typeof p !== 'string') return '';
  const resolved = resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function isPathInside(rootDir, targetPath) {
  if (!rootDir || !targetPath) return false;
  const r = normPath(rootDir);
  const t = normPath(targetPath);
  const rel = relative(r, t);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
}

function makeRunId(key) {
  return createHash('sha1').update(key).digest('hex').slice(0, 16);
}

function statInfo(path) {
  if (!path) return null;
  try {
    const s = statSync(path);
    return {
      mtimeMs: s.mtimeMs, size: s.size, isDir: s.isDirectory(), isFile: s.isFile(),
      identity: `${s.dev}:${s.ino}:${s.birthtimeMs}`,
    };
  } catch {
    return null;
  }
}

function safeReaddir(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function resolveContainedFile(rootDir, candidatePath) {
  if (!rootDir || !candidatePath) return null;
  try {
    const rootReal = realpathSync.native(rootDir);
    const targetReal = realpathSync.native(candidatePath);
    const st = statSync(targetReal);
    if (!st.isFile()) return null;
    return isPathInside(rootReal, targetReal) ? targetReal : null;
  } catch {
    return null;
  }
}

function readFullUtf8(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readCachedJson(path, cache = statusJsonCache, limit = 512, project = null) {
  const st = statInfo(path);
  if (!st?.isFile || st.size === 0) return null;
  const stamp = `${st.mtimeMs}:${st.size}`;
  const cached = cache.get(path);
  if (cached && cached.stamp === stamp) return cached.data;
  const raw = readFullUtf8(path);
  if (!raw || !raw.trim()) return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const data = project ? project(value) : value;
  setBounded(cache, path, { stamp, data }, limit);
  return data;
}

function isPidAlive(pid) {
  const num = Number(pid);
  if (!Number.isInteger(num) || num <= 0) return false;
  try {
    process.kill(num, 0);
    return true;
  } catch (err) {
    return err && err.code === 'EPERM';
  }
}

function isZstdFile(path) {
  if (!path) return false;
  if (path.toLowerCase().endsWith('.zst')) return true;
  let fd;
  try {
    fd = openSync(path, 'r');
    const hdr = Buffer.alloc(4);
    const n = readSync(fd, hdr, 0, 4, 0);
    return n === 4 && hdr.equals(ZSTD_MAGIC);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function matchesRolloutFilename(filePath, sidLower) {
  const name = basename(filePath).toLowerCase();
  return name.startsWith('rollout-') && (name.endsWith(`-${sidLower}.jsonl`) || name.endsWith(`-${sidLower}.jsonl.zst`));
}

function validateRolloutRealpath(roots, candidatePath, sidLower) {
  if (!candidatePath) return null;
  for (const root of roots) {
    const contained = resolveContainedFile(root, candidatePath);
    if (contained && matchesRolloutFilename(contained, sidLower)) {
      return contained;
    }
  }
  return null;
}

// Build an index only on the first stale/missing hint in a discovery pass. Detail
// and Raw lookups for one session can still stop at the first validated match.
function* rolloutFiles(rootDir) {
  const stack = [rootDir];
  while (stack.length) {
    const cur = stack.pop();
    for (const e of safeReaddir(cur)) {
      if (e.isDirectory()) {
        stack.push(join(cur, e.name));
      } else if (e.isFile() && /^rollout-/i.test(e.name)) {
        const match = /-([0-9a-f-]{36})\.jsonl(?:\.zst)?$/i.exec(e.name);
        if (match) yield [match[1].toLowerCase(), join(cur, e.name)];
      }
    }
  }
}

function findRolloutInTree(rootDir, sidLower, byRoot) {
  if (byRoot && !byRoot.has(rootDir)) {
    const paths = new Map();
    for (const [sid, path] of rolloutFiles(rootDir)) {
      if (!paths.has(sid)) paths.set(sid, []);
      paths.get(sid).push(path);
    }
    byRoot.set(rootDir, paths);
  }

  if (byRoot) {
    for (const path of byRoot.get(rootDir).get(sidLower) || []) {
      const found = validateRolloutRealpath([rootDir], path, sidLower);
      if (found) return found;
    }
  } else {
    for (const [sid, path] of rolloutFiles(rootDir)) {
      if (sid !== sidLower) continue;
      const found = validateRolloutRealpath([rootDir], path, sidLower);
      if (found) return found;
    }
  }
  return null;
}

export function resolveRolloutBySessionId(sessionId, hintPath = null, byRoot = null) {
  if (!UUID_RE.test(sessionId || '')) return null;
  const sidLower = sessionId.toLowerCase();
  const roots = getCodexSessionRoots();

  if (hintPath) {
    const validHint = validateRolloutRealpath(roots, hintPath, sidLower);
    if (validHint) {
      setBounded(rolloutPathIndexCache, sidLower, { path: validHint, checkedAt: Date.now() }, 256);
      return validHint;
    }
  }

  const cached = rolloutPathIndexCache.get(sidLower);
  if (cached) {
    if (cached.path) {
      const validCached = validateRolloutRealpath(roots, cached.path, sidLower);
      if (validCached) return validCached;
    } else if (Date.now() - cached.checkedAt < 3000) {
      return null;
    }
  }

  for (const root of roots) {
    const found = findRolloutInTree(root, sidLower, byRoot);
    if (found) {
      setBounded(rolloutPathIndexCache, sidLower, { path: found, checkedAt: Date.now() }, 256);
      return found;
    }
  }

  setBounded(rolloutPathIndexCache, sidLower, { path: null, checkedAt: Date.now() }, 256);
  return null;
}

function isConfirmedSessionStatus(d) {
  if (!d || !UUID_RE.test(d.session_id || '')) return false;
  if (d.error_kind === 'invalid_session') return false;
  if (d.session_confirmed === false) return false;
  return Boolean(d.desktop_url || d.native_session || d.sidebar_registered || d.state === 'finished');
}

function extractTitleFromPrompt(text) {
  if (!text) return '';
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const clean = trimmed.replace(/^#+\s*/, '').trim();
    if (clean) return clean.length > 100 ? `${clean.slice(0, 100)}…` : clean;
  }
  return '';
}

function listStatusFilesInDir(dir, entries = safeReaddir(dir)) {
  const out = [];
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith('.status.json')) {
      const turnId = e.name.slice(0, -'.status.json'.length);
      if (!SAFE_TURN_ID_RE.test(turnId)) continue;
      const fullPath = resolveContainedFile(dir, join(dir, e.name));
      if (!fullPath) continue;
      const st = statInfo(fullPath);
      if (st) out.push({ name: e.name, turnId, path: fullPath, mtimeMs: st.mtimeMs });
    }
  }
  return out;
}

const isStatusFile = (entry) => entry.isFile() && entry.name.endsWith('.status.json');

function scanRunRoots(appDataDir, conversationId, addRun) {
  const gateDirs = new Set();
  function scan(dir, depth, seedMeta) {
    const entries = safeReaddir(dir);
    if (entries.some(isStatusFile)) addRun?.(dir, seedMeta, entries);
    else if (entries.some((e) => e.isFile() && e.name === 'gate-state.json')) gateDirs.add(dir);
    if (depth > 0) {
      for (const e of entries) {
        if (e.isDirectory()) scan(join(dir, e.name), depth - 1, seedMeta);
      }
    }
  }

  const brainDir = join(appDataDir, 'brain');
  if (UUID_RE.test(conversationId)) {
    scan(join(brainDir, conversationId, 'scratch'), 2, { conversation_id: conversationId });
  }
  const convDirs = [];
  for (const e of safeReaddir(brainDir)) {
    if (!e.isDirectory() || !UUID_RE.test(e.name) || e.name.toLowerCase() === conversationId.toLowerCase()) continue;
    const dir = join(brainDir, e.name, 'scratch');
    const st = statInfo(dir);
    if (st?.isDir) convDirs.push({ dir, id: e.name, mtimeMs: st.mtimeMs });
  }
  convDirs.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const { dir, id } of convDirs.slice(0, MAX_BRAIN_CONVERSATIONS_SCAN)) {
    scan(dir, 2, { conversation_id: id });
  }
  scan(join(tmpdir(), 'codex-loop'), 1, null);
  return gateDirs;
}

function inferConversationFromRunDir(runDir, appDataDir) {
  const brainDir = join(appDataDir, 'brain');
  if (!isPathInside(brainDir, runDir)) return null;
  const rel = relative(normPath(brainDir), normPath(runDir));
  const firstSegment = rel.split(sep)[0];
  return UUID_RE.test(firstSegment) ? firstSegment : null;
}

function pathMatchesAnyWorkspace(workDir, workspacePaths) {
  if (!workDir || !workspacePaths.length) return false;
  for (const wsRaw of workspacePaths) {
    if (!wsRaw) continue;
    if (isPathInside(wsRaw, workDir) || isPathInside(workDir, wsRaw)) {
      return true;
    }
  }
  return false;
}

function resolveTurnFiles(runDir, turnId, statusData, isFirstTurn, byRoot = null) {
  const files = {
    status: resolveContainedFile(runDir, join(runDir, `${turnId}.status.json`)),
    events: resolveContainedFile(runDir, join(runDir, `${turnId}.events.jsonl`)),
    handoff: resolveContainedFile(runDir, join(runDir, `${turnId}.handoff.json`)),
    stderr: resolveContainedFile(runDir, join(runDir, `${turnId}.stderr.txt`)),
    prompt: null,
    promptSource: 'none',
    rollout: null,
  };

  // Only accept prompt files strictly contained within runDir (blocks arbitrary file reads / symlinks).
  const promptCandidates = [
    { path: join(runDir, `${turnId}.prompt.txt`), src: 'prompt_file' },
    { path: statusData?.prompt_file, src: 'prompt_file' },
    { path: statusData?.source_prompt_file, src: 'source_prompt_file' },
  ];
  if (isFirstTurn) {
    promptCandidates.push({ path: join(runDir, 'prompt.txt'), src: 'legacy_prompt_txt' });
  }
  for (const c of promptCandidates) {
    if (!c.path) continue;
    const safePath = resolveContainedFile(runDir, c.path);
    if (safePath) {
      files.prompt = safePath;
      files.promptSource = c.src;
      break;
    }
  }

  if (isConfirmedSessionStatus(statusData)) {
    files.rollout = resolveRolloutBySessionId(statusData.session_id, statusData.native_session, byRoot);
  }
  return files;
}

function computeTurnEffectiveState(data) {
  const raw = data?.state || 'unknown';
  if (raw !== 'running') return { effectiveState: raw, isAlive: false };
  const alive = isPidAlive(data.runner_pid) || isPidAlive(data.cli_pid);
  return { effectiveState: alive ? 'running' : 'interrupted', isAlive: alive };
}

function settingsOrNull(settings) {
  return settings && (settings.model || settings.effort || settings.service_tier || settings.approval || settings.sandbox)
    ? settings : null;
}

function requestedSettings(data) {
  return settingsOrNull({
    model: data.requested_model ?? null,
    effort: data.requested_effort ?? null,
    service_tier: data.requested_tier ?? null,
  });
}

function runSettingsMeta(turns, activeTurn) {
  const focus = activeTurn || turns.findLast((t) => t.effective || t.requested);
  const settings = focus?.effective || focus?.requested;
  return {
    model: settings?.model ?? null,
    effort: settings?.effort ?? null,
    serviceTier: settings?.service_tier ?? null,
    metaSource: focus?.effectiveSource || (focus?.requested ? 'requested' : null),
    metaTurnNumber: focus?.turnNumber ?? null,
  };
}

const VALID_STATUS_STATES = new Set(['running', 'finished', 'failed', 'stopped']);

function isCodexLoopStatusData(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return false;
  if (typeof d.state !== 'string' || !VALID_STATUS_STATES.has(d.state)) return false;
  if (typeof d.started_at !== 'string' || !d.started_at.trim()) return false;
  // Require codex-loop runtime fields or bootStatus shape (running + valid runner_pid) so unrelated *.status.json fixtures in scratch/ are ignored.
  if (d.work_dir || d.run_dir || d.task_kind || d.cli_path || d.events_file || d.handoff_file || d.session_id || d.attempted_session_id) {
    return true;
  }
  return d.state === 'running' && Number.isInteger(d.runner_pid) && d.runner_pid > 0;
}

function readStatusRecordsInDir(dir, statusFiles = listStatusFilesInDir(dir)) {
  const records = [];
  for (const sf of statusFiles) {
    const data = readCachedJson(sf.path);
    if (!isCodexLoopStatusData(data)) continue;
    records.push({ file: sf, data });
  }
  records.sort((a, b) => {
    const ta = Date.parse(a.data.started_at || '') || a.file.mtimeMs;
    const tb = Date.parse(b.data.started_at || '') || b.file.mtimeMs;
    if (ta !== tb) return ta - tb;
    return a.file.name.localeCompare(b.file.name);
  });
  return records;
}

function readGateIndex(path) {
  return readCachedJson(path, gateIndexCache, 512, (state) => ({
    batchId: state?.batch_id,
    updatedMs: Date.parse(state?.updated_at) || 0,
    placeholder: state?.snapshot_id === null && state.final_status === 'pending_score'
      && Array.isArray(state.third_party_reviews) && state.third_party_reviews.length === 0,
    summary: summarizeGate(state),
  }));
}

function indexBatchGates(search, scannedDirs, parents = search.parents) {
  const dirs = new Set(scannedDirs);
  for (const parent of parents) {
    dirs.add(parent);
    for (const e of safeReaddir(parent)) {
      if (e.isDirectory()) dirs.add(join(parent, e.name));
    }
  }

  const byBatch = new Map();
  for (const dir of dirs) {
    if (search.runDirs.has(normPath(dir))) continue;
    const path = resolveContainedFile(dir, join(dir, 'gate-state.json'));
    if (!path) continue;
    const gate = readGateIndex(path);
    if (typeof gate?.batchId !== 'string' || !gate.batchId.trim()) continue;
    // A sibling outside the scratch/temp scan can itself be another subtask.
    if (!scannedDirs.has(dir) && safeReaddir(dir).some(isStatusFile)) continue;
    if (!byBatch.has(gate.batchId)) byBatch.set(gate.batchId, []);
    byBatch.get(gate.batchId).push({
      dir, conversationId: inferConversationFromRunDir(dir, search.appDataDir), updatedMs: gate.updatedMs,
    });
  }
  return byBatch;
}

function resolveGateDir(entry, batchGates) {
  if (!entry.batchId) return entry.runDir;
  const local = resolveContainedFile(entry.runDir, join(entry.runDir, 'gate-state.json'));
  if (local && !readGateIndex(local)?.placeholder) return entry.runDir;

  const parentDir = dirname(entry.runDir);
  if (!batchGates) {
    // A matching neighbor outranks every remote gate. Check it before walking other conversations on a detail/Raw poll.
    const search = entry[BATCH_GATE_SEARCH];
    batchGates = indexBatchGates(search, new Set(), [parentDir]);
    if (!batchGates.has(entry.batchId)) {
      batchGates = indexBatchGates(search, scanRunRoots(search.appDataDir, search.conversationId));
    }
  }
  const matches = batchGates.get(entry.batchId);
  if (!matches) return entry.runDir;
  const parent = normPath(parentDir);
  let best;
  let bestRank = -1;
  for (const gate of matches) {
    const nearby = normPath(gate.dir) === parent || normPath(dirname(gate.dir)) === parent;
    const sameConversation = gate.conversationId && gate.conversationId.toLowerCase() === entry.conversationId?.toLowerCase();
    const rank = (nearby ? 2 : 0) + (sameConversation ? 1 : 0);
    if (rank > bestRank || (rank === bestRank && gate.updatedMs > best.updatedMs)) {
      best = gate;
      bestRank = rank;
    }
  }
  return best.dir;
}

function gateManifest(gateDir) {
  const names = [
    'gate-state.json',
    ...safeReaddir(gateDir).map((e) => e.name).filter((n) => REVIEW_FILE_RE.test(n) || REVIEW_LOG_RE.test(n)).sort(),
  ];
  const files = new Map();
  const stamps = [];
  let updatedMs = 0;
  for (const name of names) {
    const path = resolveContainedFile(gateDir, join(gateDir, name));
    const stat = statInfo(path);
    if (!stat) continue;
    files.set(name, path);
    stamps.push(`${path}:${stat.mtimeMs}:${stat.size}`);
    updatedMs = Math.max(updatedMs, stat.mtimeMs);
  }
  return { files, signature: stamps.join('|'), updatedMs };
}

function clipInlineText(text) {
  if (typeof text !== 'string' || !text) return '';
  return text.length > MAX_INLINE_OUTPUT_CHARS ? `${text.slice(0, MAX_INLINE_OUTPUT_CHARS)}\n…(已截断，完整内容请看日志)` : text;
}

function decodeReviewDisplay(r, adapter) {
  let rawOutput = typeof r.raw_output === 'string' ? r.raw_output : '';
  let thinking = typeof r.thinking === 'string' ? r.thinking.trim() : '';
  let usage = sanitizeUsage(r.usage);
  // Older timeout receipts can contain an unfinished event stream instead of a parsed reply.
  if ((!adapter || adapter === 'dsh-headless') && rawOutput.trimStart().startsWith('{"type":')) {
    const events = [];
    for (const line of rawOutput.trim().split(/\r?\n/)) {
      try { events.push(JSON.parse(line)); } catch {} // Retain complete events from a truncated stream.
    }
    const textFor = type => events.filter(e => e?.type === type && typeof e.text === 'string' && e.text.trim())
      .map(e => e.text.trim()).join('\n\n');
    const final = events.at(-1);
    const finalText = final?.type === 'final' && typeof final.text === 'string' ? final.text.trim() : '';
    const body = finalText || textFor('text');
    const thoughts = textFor('thinking');
    let total = null;
    for (const ev of events) {
      if (ev?.type !== 'status' || ev.phase !== 'step_end' || !ev.usage) continue;
      const counts = sanitizeUsage({ input_tokens: ev.usage.inputTokens, output_tokens: ev.usage.outputTokens,
        cached_input_tokens: ev.usage.cacheReadTokens, reasoning_output_tokens: ev.usage.reasoningTokens });
      if (!counts) continue;
      total ??= { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, reasoning_output_tokens: 0 };
      for (const [key, count] of Object.entries(counts)) total[key] += count;
    }
    if (body || thoughts || total) {
      rawOutput = body;
      thinking ||= thoughts;
      usage ??= total;
    }
  }
  return { raw_output: clipInlineText(rawOutput), thinking: clipInlineText(thinking), usage };
}

function sanitizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const out = {};
  for (const k of ['input_tokens', 'cached_input_tokens', 'output_tokens', 'reasoning_output_tokens']) {
    if (typeof usage[k] === 'number' && Number.isFinite(usage[k])) out[k] = usage[k];
  }
  return Object.keys(out).length ? out : null;
}

function reviewTimestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    || !Number.isFinite(Date.parse(value))) return null;
  // Date.parse normalizes impossible calendar dates such as February 30.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day) ? value : null;
}

function reviewCounters(source, keys, nullable = false) {
  const counts = {};
  for (const key of keys) {
    const value = source?.[key];
    if ((Number.isSafeInteger(value) && value >= 0) || (nullable && value === null)) counts[key] = value;
  }
  return Object.keys(counts).length ? counts : null;
}

function gateSummary(manifest, detailed = false) {
  const path = manifest.files.get('gate-state.json');
  if (!path) return null;
  if (!detailed) return readGateIndex(path)?.summary || summarizeGate(null);
  return summarizeGate(readCachedJson(path, gateDetailCache, 8), manifest);
}

function summarizeGate(state, manifest = null) {
  if (!state || state.schema_version !== 1 || !Array.isArray(state.third_party_reviews)
    || state.third_party_reviews.some((r) => !Array.isArray(r?.findings) || r.findings.some((f) => typeof f?.severity !== 'string'))) {
    return { final_status: 'inconclusive', review_in_progress: false, final_reason: '无法读取门禁账本', third_party_reviews: [] };
  }
  const cfgRev = state.config_snapshot?.reviewer;
  const reviewer = cfgRev && typeof cfgRev === 'object' ? {
    id: typeof cfgRev.id === 'string' ? cfgRev.id : '',
    display_name: typeof cfgRev.display_name === 'string' ? cfgRev.display_name : '',
    adapter: typeof cfgRev.adapter === 'string' ? cfgRev.adapter : '',
    model: typeof cfgRev.model === 'string' ? cfgRev.model : null,
    effort: typeof cfgRev.effort === 'string' ? cfgRev.effort : null,
  } : null;
  const summary = {
    final_status: state.final_status,
    review_in_progress: state.final_status === 'pending_review' && state.third_party_reviews.at(-1)?.error_kind === 'awaiting_receipt',
    snapshot_id: state.snapshot_id,
    volume: state.volume_metrics?.volume,
    scope: state.assessment?.scope,
    risk: state.assessment?.risk,
    total_score: state.assessment?.total_score,
    gate_locked: state.gate_locked,
    reviewer,
  };
  if (!manifest) return summary;
  const excluded = state.volume_metrics?.excluded_from_scoring;
  if (excluded) {
    const { files, lines, additions, deletions, paths } = excluded;
    summary.excluded_from_scoring = { files, lines, additions, deletions, paths };
  }
  const a = state.assessment?.assessor;
  return {
    ...summary,
    assessor: ['subagent', 'typesafe', 'rule'].includes(a?.provider) ? {
      provider: a.provider,
      model: typeof a.model === 'string' ? a.model : null,
      response_model: typeof a.response_model === 'string' ? a.response_model : null,
      latency_ms: Number.isSafeInteger(a.latency_ms) && a.latency_ms >= 0 ? a.latency_ms : null,
      fallback_reason: typeof a.fallback_reason === 'string' ? a.fallback_reason : null,
    } : null,
    final_reason: state.final_reason,
    third_party_reviews: state.third_party_reviews.map((r) => {
      const adapter = r.adapter ?? (reviewer && reviewer.id === r.reviewer ? reviewer.adapter : undefined);
      const display = decodeReviewDisplay(r, adapter);
      return {
        round: r.round,
        reviewer: r.reviewer,
        adapter: ['dsh-headless', 'cli', 'mcp'].includes(adapter) ? adapter : null,
        started_at: reviewTimestamp(r.started_at),
        review_started_at: reviewTimestamp(r.review_started_at),
        finished_at: reviewTimestamp(r.finished_at),
        timings_ms: reviewCounters(r.timings_ms, ['snapshot_verify_ms', 'pre_fingerprint_ms', 'startup_ms',
          'review_run_ms', 'process_ms', 'post_fingerprint_ms', 'total_ms'], true),
        metrics: reviewCounters(r.metrics, ['steps', 'tool_calls']),
        reviewer_session_id: typeof r.reviewer_session_id === 'string' && r.reviewer_session_id.trim() ? r.reviewer_session_id : null,
        display_name: typeof r.display_name === 'string' && r.display_name ? r.display_name : (reviewer?.id === r.reviewer ? reviewer.display_name : null),
        model: typeof r.model === 'string' && r.model ? r.model : null,
        effort: typeof r.effort === 'string' && r.effort ? r.effort : null,
        snapshot_id: r.snapshot_id,
        verdict: r.verdict,
        summary: r.summary,
        error_kind: r.error_kind,
        raw_output: display.raw_output,
        thinking: display.thinking,
        usage: display.usage,
        findings: r.findings.map(({ severity, issue, evidence, suggestion }) => ({ severity, issue, evidence, suggestion })),
        rawFile: manifest.files.has(`third-party-review-${r.round}.json`) ? `third-party-review-${r.round}.json` : null,
        logFile: manifest.files.has(`third-party-review-${r.round}.log`) ? `third-party-review-${r.round}.log` : null,
      };
    }),
  };
}

function summarizeRunDir(runDir, seedMeta, appDataDir, statusFiles, byRoot) {
  const statuses = readStatusRecordsInDir(runDir, statusFiles);
  if (statuses.length === 0) return null;

  const first = statuses[0].data;
  const latest = statuses[statuses.length - 1].data;
  const latestFile = statuses[statuses.length - 1].file;

  const conversationId =
    latest.conversation_id ||
    first.conversation_id ||
    seedMeta?.conversation_id ||
    inferConversationFromRunDir(runDir, appDataDir) ||
    null;

  // Keep strictly paired confirmed sessions (never mix session B's ID with session A's desktopUrl/nativeSession).
  const confirmedMap = new Map();
  let sidebarTitle = null;
  for (const { data: d } of statuses) {
    if (d.sidebar_title) sidebarTitle = d.sidebar_title;
    if (!isConfirmedSessionStatus(d)) continue;
    const sid = d.session_id.toLowerCase();
    const prev = confirmedMap.get(sid);
    const resolvedRollout = resolveRolloutBySessionId(sid, d.native_session, byRoot) || prev?.nativeSession || null;
    confirmedMap.delete(sid);
    confirmedMap.set(sid, {
      sessionId: sid,
      desktopUrl: d.desktop_url || prev?.desktopUrl || `codex://threads/${sid}`,
      nativeSession: resolvedRollout,
    });
  }

  const confirmedSessions = [...confirmedMap.values()];
  const latestConfirmed = confirmedSessions.length > 0 ? confirmedSessions[confirmedSessions.length - 1] : null;
  const workDir = latest.work_dir || first.work_dir || seedMeta?.work_dir || '';

  let title = sidebarTitle || seedMeta?.title || '';
  if (!title) {
    const firstFiles = resolveTurnFiles(runDir, statuses[0].file.turnId, first, true, byRoot);
    if (firstFiles.prompt) {
      const txt = readFullUtf8(firstFiles.prompt);
      if (txt) title = extractTitleFromPrompt(txt);
    }
  }
  if (!title) title = basename(runDir);

  const turns = statuses.map(({ data }, idx) => {
    const confirmedAppServer = data.engine === 'app-server' && isConfirmedSessionStatus(data);
    const effective = (data.state === 'finished' || data.exit_code === 0 || confirmedAppServer)
      ? settingsOrNull(data.effective)
      : null;
    return {
      turnNumber: idx + 1,
      effectiveState: computeTurnEffectiveState(data).effectiveState,
      effective,
      effectiveSource: effective ? 'status' : null,
      requested: requestedSettings(data),
    };
  });
  const activeTurn = turns.findLast((t) => t.effectiveState === 'running');

function pickDefinedField(key, ...objs) {
  for (const obj of objs) {
    if (obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key)) {
      return obj[key] ?? null;
    }
  }
  return null;
}

  const startedAt = first.started_at || new Date(statuses[0].file.mtimeMs).toISOString();
  const updatedMs = Math.max(
    Date.parse(latest.finished_at || '') || 0,
    Date.parse(latest.started_at || '') || 0,
    latestFile.mtimeMs,
  );
  const updatedAt = new Date(updatedMs).toISOString();

  return {
    id: makeRunId(`dir:${normPath(runDir)}`),
    runDir,
    workDir,
    worktreePath: pickDefinedField('worktree_path', latest, first, seedMeta),
    engine: pickDefinedField('engine', latest, first, seedMeta),
    batchId: pickDefinedField('batch_id', latest, first, seedMeta),
    subtaskId: pickDefinedField('subtask_id', latest, first, seedMeta),
    conversationId,
    sessionId: latestConfirmed?.sessionId || null,
    desktopUrl: latestConfirmed?.desktopUrl || null,
    nativeSession: latestConfirmed?.nativeSession || null,
    confirmedSessions,
    title,
    taskKind: latest.task_kind || first.task_kind || 'implement',
    mode: latest.requested_mode || first.requested_mode || null,
    ...runSettingsMeta(turns, activeTurn),
    state: latest.state || 'unknown',
    effectiveState: activeTurn ? 'running' : turns[turns.length - 1].effectiveState,
    isAlive: Boolean(activeTurn),
    turnsCount: statuses.length,
    startedAt,
    updatedAt,
    rolloutOnly: false,
  };
}

// The synchronous discovery API and the sidecar share one scanner. The sidecar
// yields between directories so an open detail / Raw request can keep running.
export function* scanRuns(appDataDir, conversationId, workspacesInput, previous = null, selectedId = '') {
  const rawList = Array.isArray(workspacesInput) ? workspacesInput : (workspacesInput ? [workspacesInput] : []);
  const workspacePaths = rawList.map(uriToLocalPath).filter(Boolean);
  const index = readCachedJson(join(appDataDir, 'codex-loop', 'runs.json'), indexCache, 4, (items) => {
    const dirs = new Map();
    if (Array.isArray(items)) {
      for (const item of items) {
        if (item?.run_dir) dirs.set(normPath(item.run_dir), item);
      }
    }
    return dirs;
  });
  const entriesByDir = new Map();
  const legacy = previous ? previous.legacy : new Map();
  const scannedGateDirs = previous ? previous.scannedGateDirs : scanRunRoots(appDataDir, conversationId, (dir, seedMeta, entries) => {
    const key = normPath(dir);
    legacy.set(key, { runDir: dir, seedMeta });
    entriesByDir.set(key, entries);
  });
  const sources = new Map();
  if (index) {
    for (const [key, seedMeta] of index) sources.set(key, { runDir: seedMeta.run_dir, seedMeta });
  }
  for (const [key, source] of legacy) {
    if (!sources.has(key)) sources.set(key, source);
  }

  const runs = [];
  const byRoot = new Map();
  const seenSessions = new Set();
  const rolloutOnlySeeds = [];
  const refreshed = new Set();
  for (const [key, { runDir, seedMeta }] of sources) {
    let summary = previous && previous.byDir.get(key);
    // Index writes replace the whole file. Only re-read directories whose seed
    // changed, the selected run and ongoing work (including queued reviews).
    const indexedChange = previous && previous.index !== index &&
      JSON.stringify(previous.index?.get(key)) !== JSON.stringify(index?.get(key));
    if (previous && !summary && !indexedChange && seedMeta?.state !== 'running') continue;
    if (!summary || indexedChange || summary.id === selectedId || summary.effectiveState === 'running'
      || summary.gate?.final_status === 'pending_review' || summary.gate?.final_status === 'pending_score') {
      yield;
      const statusFiles = listStatusFilesInDir(runDir, entriesByDir.get(key));
      if (!statusFiles.length && index?.has(key)) {
        rolloutOnlySeeds.push(seedMeta);
        continue;
      }
      summary = summarizeRunDir(runDir, seedMeta, appDataDir, statusFiles, byRoot);
      if (!summary) continue;
      refreshed.add(summary);
    } else if (summary.rolloutOnly) {
      // Native directory sessions take precedence over archive-only seeds.
      rolloutOnlySeeds.push(seedMeta);
      continue;
    }
    for (const s of summary.confirmedSessions) seenSessions.add(s.sessionId);
    runs.push(summary);
  }

  // Keep archived runs whose RunDir was pruned, preserving ALL confirmed sessions in that directory.
  for (const seed of rolloutOnlySeeds) {
    const cached = previous && previous.byDir.get(normPath(seed.run_dir));
    if (cached?.rolloutOnly && cached.id !== selectedId && previous.index === index
      && cached.confirmedSessions.every((s) => !seenSessions.has(s.sessionId))) {
      for (const s of cached.confirmedSessions) seenSessions.add(s.sessionId);
      runs.push(cached);
      continue;
    }
    yield;
    const rawSessions = Array.isArray(seed.sessions) && seed.sessions.length > 0
      ? seed.sessions
      : (seed.session_id ? [{ session_id: seed.session_id, desktop_url: seed.desktop_url, native_session: seed.native_session }] : []);

    const confirmedSessions = [];
    for (const s of rawSessions) {
      if (!s || !UUID_RE.test(s.session_id || '')) continue;
      const sid = s.session_id.toLowerCase();
      if (seenSessions.has(sid)) continue;
      const rolloutPath = resolveRolloutBySessionId(sid, s.native_session, byRoot);
      if (!rolloutPath) continue;
      seenSessions.add(sid);
      confirmedSessions.push({
        sessionId: sid,
        desktopUrl: s.desktop_url || `codex://threads/${sid}`,
        nativeSession: rolloutPath,
      });
    }
    if (confirmedSessions.length === 0) continue;

    const latest = confirmedSessions[confirmedSessions.length - 1];
    const st = statInfo(latest.nativeSession);
    const archived = {
      id: makeRunId(`rollout:${normPath(seed.run_dir || latest.nativeSession)}`),
      runDir: seed.run_dir,
      workDir: seed.work_dir || '',
      worktreePath: seed.worktree_path || null,
      engine: seed.engine || null,
      batchId: seed.batch_id || null,
      subtaskId: seed.subtask_id || null,
      conversationId: seed.conversation_id || null,
      sessionId: latest.sessionId,
      desktopUrl: latest.desktopUrl,
      nativeSession: latest.nativeSession,
      confirmedSessions,
      title: seed.title || basename(seed.run_dir || latest.nativeSession),
      taskKind: seed.task_kind || 'implement',
      mode: null,
      ...runSettingsMeta([]),
      state: seed.state || 'finished',
      effectiveState: seed.state === 'running' ? 'interrupted' : (seed.state || 'finished'),
      isAlive: false,
      turnsCount: null,
      startedAt: seed.started_at || (st ? new Date(st.mtimeMs).toISOString() : null),
      updatedAt: seed.updated_at || (st ? new Date(st.mtimeMs).toISOString() : null),
      rolloutOnly: true,
    };
    refreshed.add(archived);
    runs.push(archived);
  }

  const parents = new Set(runs.filter((r) => r.batchId).map((r) => dirname(r.runDir)));
  const search = { appDataDir, conversationId, parents, runDirs: new Set(sources.keys()) };
  const batches = new Set([...refreshed].map((r) => r.batchId).filter(Boolean));
  const changedParents = new Set([...refreshed].filter((r) => r.batchId).map((r) => dirname(r.runDir)));
  const gateDirs = new Set(scannedGateDirs);
  if (previous) {
    for (const r of previous.result.runs) {
      if (batches.has(r.batchId) && r.gateDir !== r.runDir) gateDirs.add(r.gateDir);
    }
  }
  const batchGates = batches.size ? indexBatchGates(search, gateDirs, changedParents) : null;
  const manifests = new Map();
  for (let i = 0; i < runs.length; i++) {
    let r = runs[i];
    if (!refreshed.has(r)) {
      if (!batches.has(r.batchId)) continue;
      // A shared gate can change without any of its sibling statuses changing.
      runs[i] = r = { ...r };
    }
    yield;
    if (r.batchId) r[BATCH_GATE_SEARCH] = search;
    r.gateDir = resolveGateDir(r, batchGates);
    if (!manifests.has(r.gateDir)) manifests.set(r.gateDir, gateManifest(r.gateDir));
    const gateFiles = manifests.get(r.gateDir);
    r.gate = gateSummary(gateFiles);
    r.gateSignature = gateFiles.signature;
    if (gateFiles.updatedMs > (Date.parse(r.updatedAt) || 0)) r.updatedAt = new Date(gateFiles.updatedMs).toISOString();
    if (conversationId && r.conversationId && r.conversationId.toLowerCase() === conversationId.toLowerCase()) {
      r.scope = 'conversation';
    } else if (pathMatchesAnyWorkspace(r.workDir, workspacePaths)) {
      r.scope = 'workspace';
    } else {
      r.scope = 'other';
    }
  }

  const scopeRank = { conversation: 0, workspace: 1, other: 2 };
  runs.sort((a, b) => {
    if (scopeRank[a.scope] !== scopeRank[b.scope]) return scopeRank[a.scope] - scopeRank[b.scope];
    if (a.isAlive !== b.isAlive) return a.isAlive ? -1 : 1;
    return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
  });

  const defaultRunId = runs[0]?.id || null;
  const result = { runs, defaultRunId, conversationId: conversationId || null, workspacePaths };
  const byDir = new Map(runs.map((r) => [normPath(r.runDir), r]));
  return { result, byDir, index, legacy, scannedGateDirs };
}

export function discoverRuns(appDataDir, conversationId = '', workspacesInput = []) {
  const scanner = scanRuns(appDataDir, conversationId, workspacesInput);
  let step = scanner.next();
  while (!step.done) step = scanner.next();
  const { result } = step.value;
  runRegistry.clear();
  for (const r of result.runs) runRegistry.set(r.id, r);
  return result;
}

export function getRegisteredRun(runId) {
  return runRegistry.get(runId) || null;
}

export function findConfirmedSessionInRegistry(sessionId) {
  if (!UUID_RE.test(sessionId || '')) return null;
  const target = sessionId.toLowerCase();
  for (const r of runRegistry.values()) {
    const found = (r.confirmedSessions || []).find((s) => s.sessionId === target);
    if (found) return { run: r, session: found };
  }
  return null;
}

function clampText(text, maxChars = MAX_INLINE_OUTPUT_CHARS) {
  if (typeof text !== 'string') return { text: '', truncated: false, fullChars: 0 };
  if (text.length <= maxChars) return { text, truncated: false, fullChars: text.length };
  return { text: text.slice(0, maxChars), truncated: true, fullChars: text.length };
}

function normalizeEventItem(item, workDir) {
  const id = item.id || null;
  const status = item.status || 'completed';

  if (item.type === 'command_execution') {
    const out = clampText(item.aggregated_output || '');
    return {
      kind: 'command',
      id,
      status,
      command: item.command || '',
      output: out.text,
      outputTruncated: out.truncated,
      outputFullChars: out.fullChars,
      exitCode: item.exit_code ?? null,
    };
  }
  if (item.type === 'mcp_tool_call') {
    const argsStr = typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments ?? {}, null, 2);
    const resStr = item.result == null ? '' : (typeof item.result === 'string' ? item.result : JSON.stringify(item.result, null, 2));
    const errStr = item.error == null ? '' : (typeof item.error === 'string' ? item.error : JSON.stringify(item.error, null, 2));
    const clampedRes = clampText(resStr);
    return {
      kind: 'mcp_tool',
      id,
      status,
      server: item.server || '',
      tool: item.tool || '',
      argumentsText: clampText(argsStr, 64_000).text,
      resultText: clampedRes.text,
      resultTruncated: clampedRes.truncated,
      errorText: errStr,
    };
  }
  if (item.type === 'agent_message') {
    return {
      kind: 'agent_message',
      id,
      status,
      text: item.text || '',
      isHandoffEcho: false,
    };
  }
  if (item.type === 'reasoning') {
    return { kind: 'reasoning', id, status, text: item.text || '' };
  }
  if (item.type === 'file_change') {
    const changes = Array.isArray(item.changes)
      ? item.changes.map((c) => ({ ...c, fileUri: toSafeFileUri(c?.path, workDir) }))
      : [];
    return { kind: 'file_change', id, status, changes };
  }
  if (item.type === 'user_message') {
    return {
      kind: 'user_message',
      id,
      status,
      text: item.text || '',
      clientId: item.client_id || null,
      isSteer: Boolean(item.is_steer),
      isFollowUp: Boolean(item.is_followup),
      turnId: item.turn_id || null,
    };
  }
  if (item.type === 'web_search') {
    return { kind: 'web_search', id, status, query: item.query || '' };
  }
  if (item.type === 'todo_list') {
    return { kind: 'todo_list', id, status, items: Array.isArray(item.items) ? item.items : [] };
  }
  if (item.type === 'error') {
    return { kind: 'error', id, status: 'failed', message: item.message || JSON.stringify(item) };
  }
  return {
    kind: 'raw_item',
    id,
    status,
    itemType: item.type || 'unknown',
    rawText: clampText(JSON.stringify(item, null, 2), 64_000).text,
  };
}

function consumeEventLine(line, state, workDir) {
  if (!line.trim()) return;
  let ev;
  try {
    ev = JSON.parse(line);
  } catch {
    return;
  }
  state.eventCount++;

  if (ev.type === 'turn.started') {
    state.enteredTurn = true;
  } else if (ev.type === 'turn.completed') {
    state.enteredTurn = true;
    if (ev.usage) state.usage = ev.usage;
  } else if (ev.type === 'turn.interrupted') {
    state.enteredTurn = true;
    state.items.push({ kind: 'notice', id: null, status: 'stopped', message: '本轮已由主控中止（turn/interrupt）' });
  } else if (ev.type === 'error' || ev.type === 'turn.failed') {
    const msg = ev.message || ev.error?.message || JSON.stringify(ev);
    state.items.push({ kind: 'error', id: null, status: 'failed', message: msg });
  } else if (ev.item && (ev.type === 'item.started' || ev.type === 'item.updated' || ev.type === 'item.completed')) {
    const normalized = normalizeEventItem(ev.item, workDir);
    if (normalized.kind !== 'error') state.enteredTurn = true;
    if (normalized.kind === 'reasoning') state.hasReasoning = true;
    if (ev.type === 'item.started' && !ev.item.status) normalized.status = 'in_progress';
    if (normalized.id && state.byId.has(normalized.id)) {
      state.items[state.byId.get(normalized.id)] = normalized;
    } else {
      if (normalized.id) state.byId.set(normalized.id, state.items.length);
      state.items.push(normalized);
    }
  }
}

// Incremental byte-offset JSONL reader with StringDecoder so arbitrary-size logs never drop tail events or split UTF-8.
function parseEventsIncremental(eventsPath, workDir, handoffRawTrimmed) {
  const st = statInfo(eventsPath);
  if (!st?.isFile || st.size === 0) {
    return { items: [], usage: null, eventCount: 0, hasReasoning: false, enteredTurn: false };
  }

  let cache = eventsStreamCache.get(eventsPath);
  if (!cache || st.size < cache.offset || (st.size === cache.offset && st.mtimeMs !== cache.mtimeMs)) {
    cache = {
      offset: 0,
      mtimeMs: 0,
      partialLine: '',
      decoder: new StringDecoder('utf8'),
      state: { items: [], byId: new Map(), usage: null, eventCount: 0, hasReasoning: false, enteredTurn: false },
    };
  }

  if (st.size > cache.offset) {
    let fd;
    try {
      fd = openSync(eventsPath, 'r');
      const chunkSize = 256 * 1024;
      const buf = Buffer.allocUnsafe(Math.min(chunkSize, st.size - cache.offset));
      let pos = cache.offset;
      while (pos < st.size) {
        const toRead = Math.min(buf.length, st.size - pos);
        const bytesRead = readSync(fd, buf, 0, toRead, pos);
        if (bytesRead <= 0) break;
        pos += bytesRead;
        const decoded = cache.decoder.write(buf.subarray(0, bytesRead));
        const combined = cache.partialLine + decoded;
        const lines = combined.split(/\r?\n/);
        cache.partialLine = lines.pop() ?? '';
        for (const line of lines) {
          consumeEventLine(line, cache.state, workDir);
        }
      }
      cache.offset = pos;
      cache.mtimeMs = st.mtimeMs;
    } catch {
      return { items: [], usage: null, eventCount: 0, hasReasoning: false, enteredTurn: false };
    } finally {
      if (fd !== undefined) {
        try { closeSync(fd); } catch {}
      }
    }
    setBounded(eventsStreamCache, eventsPath, cache, 64);
  }

  // If the trailing partial line is already complete JSON (e.g. final line without trailing newline), merge it cleanly by item id.
  const outItems = cache.state.items.map((it) => {
    if (it.kind === 'agent_message' && handoffRawTrimmed) {
      return { ...it, isHandoffEcho: it.text.trim() === handoffRawTrimmed };
    }
    return it;
  });

  let extraEventCount = 0;
  let extraEntered = false;
  let extraHasReasoning = false;
  let extraUsage = cache.state.usage;
  if (cache.partialLine.trim()) {
    const tailState = {
      items: [],
      byId: new Map(),
      usage: null,
      eventCount: 0,
      hasReasoning: false,
      enteredTurn: false,
    };
    consumeEventLine(cache.partialLine, tailState, workDir);
    if (tailState.eventCount > 0) {
      extraEventCount = tailState.eventCount;
      extraEntered = tailState.enteredTurn;
      extraHasReasoning = tailState.hasReasoning;
      if (tailState.usage) extraUsage = tailState.usage;
      const mergedById = new Map(cache.state.byId);
      for (const it of tailState.items) {
        if (it.kind === 'agent_message' && handoffRawTrimmed) {
          it.isHandoffEcho = it.text.trim() === handoffRawTrimmed;
        }
        if (it.id && mergedById.has(it.id)) {
          outItems[mergedById.get(it.id)] = it;
        } else {
          if (it.id) mergedById.set(it.id, outItems.length);
          outItems.push(it);
        }
      }
    }
  }

  return {
    items: outItems,
    usage: extraUsage,
    eventCount: cache.state.eventCount + extraEventCount,
    hasReasoning: cache.state.hasReasoning || extraHasReasoning,
    enteredTurn: cache.state.enteredTurn || extraEntered,
  };
}

function isInjectedUserEnvelope(text) {
  const trimmed = (text || '').trimStart();
  if (trimmed.startsWith('# AGENTS.md instructions') && trimmed.includes('<INSTRUCTIONS>')) {
    return true;
  }
  return INJECTED_USER_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function extractMessageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n\n');
}

function rolloutSettingsPatch(payload, isContext) {
  const patch = {};
  if ('model' in payload) patch.model = payload.model;
  if ('approval_policy' in payload) patch.approval = payload.approval_policy;
  if ('service_tier' in payload) patch.service_tier = payload.service_tier;
  if (isContext && 'sandbox_policy' in payload) patch.sandbox = payload.sandbox_policy?.type ?? null;

  const effortKey = isContext ? 'effort' : 'reasoning_effort';
  const effort = effortKey in payload ? payload[effortKey] : payload.collaboration_mode?.settings?.reasoning_effort;
  if (effort !== undefined) patch.effort = effort;
  return patch;
}

function createRolloutParser() {
  const turns = [];
  const activeSettings = {};
  const turnByCodexId = new Map();
  let current = null;
  const toolIndex = new Map();

  function startTurn(ts, explicit = false, codexTurnId = null) {
    current = {
      index: turns.length,
      codexTurnId,
      explicit,
      startedAt: ts || null,
      lastActivityAt: ts || null,
      finishedAt: null,
      completed: false,
      aborted: false,
      settings: { ...activeSettings },
      promptText: '',
      reasonings: [],
      items: [],
      assistantText: '',
    };
    turns.push(current);
    if (codexTurnId) turnByCodexId.set(codexTurnId, current);
    return current;
  }

  function ensureTurn(ts) {
    return current || startTurn(ts, false, null);
  }

  function consume(line) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      return false;
    }

    const p = obj.payload;
    if (!p) return true;
    const ts = obj.timestamp || null;
    const isContext = obj.type === 'turn_context';
    if (isContext || (obj.type === 'event_msg' && p.type === 'thread_settings_applied')) {
      const patch = rolloutSettingsPatch(isContext ? p : p.thread_settings, isContext);
      Object.assign(activeSettings, patch);
      const openTurn = current && !current.completed && !current.aborted ? current : null;
      const target = (isContext && turnByCodexId.get(p.turn_id)) || openTurn;
      if (target) Object.assign(target.settings, patch);
      return true;
    }
    if (obj.type === 'event_msg') {
      if (p.type === 'task_started') {
        startTurn(ts, true, p.turn_id || null);
      } else if (p.type === 'task_complete') {
        if (current) {
          current.completed = true;
          current.lastActivityAt = ts || current.lastActivityAt;
          current.finishedAt = ts || current.lastActivityAt;
        }
      } else if (p.type === 'turn_aborted' || p.type === 'error') {
        if (current) {
          current.aborted = true;
          current.lastActivityAt = ts || current.lastActivityAt;
          current.finishedAt = ts || current.lastActivityAt;
        }
      }
      return true;
    }

    if (obj.type !== 'response_item') return true;

    if (p.type === 'message' && p.role === 'user') {
      const text = extractMessageText(p.content);
      if (!text.trim() || isInjectedUserEnvelope(text)) return true;
      // Prefer task_started turn boundaries so in-turn steering/follow-up messages stay inside the same turn.
      if (current && current.explicit && !current.completed && !current.aborted) {
        current.lastActivityAt = ts || current.lastActivityAt;
        if (!current.promptText) {
          current.promptText = text;
          if (!current.startedAt) current.startedAt = ts;
        } else {
          current.items.push({ kind: 'user_message', id: p.id || null, status: 'completed', text });
        }
      } else {
        const t = startTurn(ts, false, null);
        t.promptText = text;
      }
    } else if (p.type === 'reasoning') {
      const summaryTexts = Array.isArray(p.summary)
        ? p.summary.map((s) => s?.text).filter((t) => typeof t === 'string' && t.trim())
        : [];
      if (summaryTexts.length === 0) return true;
      const text = summaryTexts.join('\n\n');
      const t = ensureTurn(ts);
      t.lastActivityAt = ts || t.lastActivityAt;
      t.reasonings.push(text);
      t.items.push({ kind: 'reasoning', id: p.id || null, status: 'completed', text });
    } else if (p.type === 'custom_tool_call' || p.type === 'function_call') {
      const t = ensureTurn(ts);
      t.lastActivityAt = ts || t.lastActivityAt;
      const rawArgs = p.input ?? p.arguments ?? '';
      const argsText = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs, null, 2);
      const item = {
        kind: 'tool_call',
        id: p.call_id || p.id || null,
        status: p.status || 'completed',
        name: p.name || 'tool',
        argumentsText: clampText(argsText, 64_000).text,
        outputText: '',
        outputTruncated: false,
      };
      if (item.id) toolIndex.set(item.id, { turn: t, idx: t.items.length });
      t.items.push(item);
    } else if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
      const rawOut = p.output ?? '';
      const outStr = typeof rawOut === 'string' ? rawOut : JSON.stringify(rawOut, null, 2);
      const clamped = clampText(outStr);
      const ref = p.call_id ? toolIndex.get(p.call_id) : null;
      if (ref) {
        ref.turn.lastActivityAt = ts || ref.turn.lastActivityAt;
        ref.turn.items[ref.idx] = {
          ...ref.turn.items[ref.idx], outputText: clamped.text, outputTruncated: clamped.truncated,
        };
      } else {
        const t = ensureTurn(ts);
        t.lastActivityAt = ts || t.lastActivityAt;
        t.items.push({
          kind: 'tool_call',
          id: p.call_id || p.id || null,
          status: 'completed',
          name: p.name || 'tool_output',
          argumentsText: '',
          outputText: clamped.text,
          outputTruncated: clamped.truncated,
        });
      }
    } else if (p.type === 'message' && p.role === 'assistant') {
      const text = extractMessageText(p.content);
      if (!text.trim()) return true;
      const t = ensureTurn(ts);
      t.lastActivityAt = ts || t.lastActivityAt;
      t.assistantText = text;
      t.items.push({
        kind: 'agent_message',
        id: p.id || null,
        status: p.status || 'completed',
        text,
        isHandoffEcho: false,
      });
    }
    return true;
  }

  // Keep both the decoder and the unfinished line, as a poll can split a UTF-8
  // character. A valid last record without a newline is visible immediately.
  const decoder = new StringDecoder('utf8');
  let pending = '';

  function push(bytes) {
    const rows = (pending + decoder.write(bytes)).split(/\r\n?|\n/);
    pending = rows.pop();
    for (const row of rows) {
      if (row.trim()) consume(row);
    }
  }

  function snapshot() {
    if (pending.trim() && consume(pending)) pending = '';
    // Preserve the previous response if a later tool result completes an item or
    // a turn_context updates a turn from an earlier chunk.
    return turns.filter((t) => t.promptText || t.items.length > 0 || t.completed || t.aborted).map((t) => {
      const settings = { ...t.settings };
      return { ...t, settings, effective: settingsOrNull(settings), items: t.items.slice(), reasonings: t.reasonings.slice() };
    });
  }
  return { push, snapshot };
}

const ROLLOUT_OVERLAP = 128;

async function readRolloutUpdate(path, st, stamp, previous) {
  // Replacement, truncation and same-size rewrites start a fresh parser.
  let append = previous && previous.parser && previous.identity === st.identity && st.size > previous.size;
  const compressed = !append && isZstdFile(path);
  const start = append ? previous.size - previous.tail.length : 0;
  const parser = append ? previous.parser : createRolloutParser();
  let tail = Buffer.alloc(0);
  const stream = createReadStream(path, st.size ? { start, end: st.size - 1 } : {});
  let input = stream;
  if (compressed) {
    const decomp = zlib.createZstdDecompress();
    stream.on('error', (err) => decomp.destroy(err));
    input = stream.pipe(decomp);
  }
  try {
    for await (const bytes of input) {
      // A truncate + rewrite between polls may grow past the old cursor and
      // keep the same file id. Check the boundary before touching parser state.
      if (append) {
        if (!bytes.subarray(0, previous.tail.length).equals(previous.tail)) {
          return readRolloutUpdate(path, st, stamp, null);
        }
        parser.push(bytes.subarray(previous.tail.length));
        append = false;
      } else {
        parser.push(bytes);
      }
      if (!compressed) {
        tail = bytes.length >= ROLLOUT_OVERLAP
          ? Buffer.from(bytes.subarray(-ROLLOUT_OVERLAP))
          : Buffer.concat([tail, bytes]).subarray(-ROLLOUT_OVERLAP);
      }
    }
    if (stream.bytesRead !== st.size - start) return { ok: false, error: 'rollout-changed-during-read' };
    const parsed = { ok: true, turns: parser.snapshot(), mtimeMs: st.mtimeMs, stamp };
    setBounded(rolloutCache, path, {
      stamp, identity: st.identity, size: st.size, parsed, tail, parser: compressed ? null : parser,
    }, 32);
    return parsed;
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    stream.destroy();
  }
}

async function parseRolloutJsonl(path) {
  // Concurrent panes may share a session. Never append the same range twice.
  if (rolloutReads.has(path)) return rolloutReads.get(path);
  const st = statInfo(path);
  if (!st?.isFile) return { ok: false, error: 'file-missing' };
  const stamp = [st.identity, st.mtimeMs, st.size].join(':');
  const cached = rolloutCache.get(path);
  if (cached && cached.stamp === stamp) return cached.parsed;

  // Discard partial state on stream errors. Only a successful read publishes
  // the next cursor, so the next poll recovers without a stale ETag.
  rolloutCache.delete(path);
  const read = readRolloutUpdate(path, st, stamp, cached);
  rolloutReads.set(path, read);
  try {
    return await read;
  } finally {
    rolloutReads.delete(path);
  }
}

function normPromptForMatch(text) {
  return String(text || '').replace(/\r\n/g, '\n').trim();
}

function matchRolloutTurn(rolloutTurns, consumedSet, loopTurn) {
  if (!rolloutTurns || rolloutTurns.length === 0) return null;

  const targetPrompt = normPromptForMatch(loopTurn.promptText);
  const startMs = Date.parse(loopTurn.startedAt || '') || 0;
  const endMs = Date.parse(loopTurn.finishedAt || '') || 0;

  // 1. When a prompt snapshot exists, require an exact prompt match so unrelated adjacent desktop turns are never swallowed.
  if (targetPrompt) {
    let bestIdx = -1;
    let bestDelta = Infinity;
    for (let i = 0; i < rolloutTurns.length; i++) {
      if (consumedSet.has(i)) continue;
      if (normPromptForMatch(rolloutTurns[i].promptText) !== targetPrompt) continue;
      const rMs = Date.parse(rolloutTurns[i].startedAt || '') || 0;
      const delta = startMs && rMs ? Math.abs(rMs - startMs) : i;
      if (delta < bestDelta) {
        bestDelta = delta;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      consumedSet.add(bestIdx);
      return rolloutTurns[bestIdx];
    }
    return null;
  }

  // 2. Legacy runs without saved prompt snapshot only: match by timestamp window [start - 15s, end + 15s].
  if (startMs) {
    let bestIdx = -1;
    let bestDelta = Infinity;
    const upperBound = endMs ? endMs + 15_000 : startMs + 60_000;
    for (let i = 0; i < rolloutTurns.length; i++) {
      if (consumedSet.has(i)) continue;
      const rMs = Date.parse(rolloutTurns[i].startedAt || '') || 0;
      if (!rMs) continue;
      if (rMs >= startMs - 15_000 && rMs <= upperBound) {
        const delta = Math.abs(rMs - startMs);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestIdx = i;
        }
      }
    }
    if (bestIdx !== -1) {
      consumedSet.add(bestIdx);
      return rolloutTurns[bestIdx];
    }
  }

  return null;
}

function classifyRolloutTurnState(rt, isLastTurnInRollout, rolloutMtimeMs) {
  if (rt.completed) return { state: 'finished', effectiveState: 'finished' };
  if (rt.aborted) return { state: 'stopped', effectiveState: 'stopped' };
  if (!isLastTurnInRollout) return { state: 'interrupted', effectiveState: 'interrupted' };
  const actMs = Date.parse(rt.lastActivityAt || rt.startedAt || '') || rolloutMtimeMs;
  const recentlyActive = Date.now() - actMs < 90_000;
  return recentlyActive
    ? { state: 'running', effectiveState: 'running' }
    : { state: 'interrupted', effectiveState: 'interrupted' };
}

function decorateHandoffFileUris(handoff, workDir) {
  if (!handoff || !Array.isArray(handoff.changed_files)) return handoff;
  return {
    ...handoff,
    changed_files: handoff.changed_files.map((f) => ({
      ...f,
      fileUri: toSafeFileUri(f?.path, workDir),
    })),
  };
}

function buildManifestAndEtag(turnManifests, extraParts = []) {
  const parts = [];
  for (const m of turnManifests) {
    parts.push(`t:${m.turnId}:${m.effectiveState}`);
    for (const [k, fp] of Object.entries(m.files)) {
      if (!fp || k === 'promptSource') continue;
      const st = statInfo(fp);
      if (st) parts.push(`${k}:${basename(fp)}:${st.mtimeMs}:${st.size}`);
    }
  }
  for (const p of extraParts) parts.push(p);
  return createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

export async function readRunDetail(entry, clientEtag = '', listedGateDir = '') {
  if (!entry) return { error: 'not-found' };
  // The polling catalog resolves shared gates independently. Reading their
  // current manifests here avoids repeating the historical search every tick.
  const gateDir = listedGateDir || resolveGateDir(entry);
  const gateFiles = gateManifest(gateDir);

  if (entry.rolloutOnly) {
    const sessions = entry.confirmedSessions || [];
    const resolved = [];
    for (const s of sessions) {
      const rp = resolveRolloutBySessionId(s.sessionId, s.nativeSession);
      const st = statInfo(rp);
      if (st) resolved.push({ s, rp, st });
    }
    if (resolved.length === 0) return { error: 'missing-files' };

    const turns = [];
    const etagParts = [gateFiles.signature];
    for (const { s, rp } of resolved) {
      const rollout = await parseRolloutJsonl(rp);
      if (!rollout.ok) return { error: 'read-failed', message: rollout.error };
      etagParts.push(`${s.sessionId}:${rollout.stamp}`);
      for (let i = 0; i < rollout.turns.length; i++) {
        const rt = rollout.turns[i];
        const isLast = i === rollout.turns.length - 1;
        const stInfo = classifyRolloutTurnState(rt, isLast, rollout.mtimeMs);
        etagParts.push(`${s.sessionId}:${i}:${stInfo.effectiveState}`);
        turns.push({
          turnId: `desktop-${s.sessionId}-${i + 1}`,
          turnNumber: 0,
          source: 'rollout_archive',
          mode: i === 0 ? 'exec' : 'resume',
          taskKind: entry.taskKind,
          requestedMode: null,
          state: stInfo.state,
          effectiveState: stInfo.effectiveState,
          exitCode: null,
          sessionId: s.sessionId,
          desktopUrl: s.desktopUrl,
          startedAt: rt.startedAt,
          finishedAt: rt.finishedAt,
          effective: rt.effective,
          effectiveSource: rt.effective ? 'rollout' : null,
          requested: null,
          usage: null,
          errorKind: null,
          errors: [],
          promptText: rt.promptText,
          promptSource: 'rollout',
          items: rt.items,
          reasonings: [],
          eventCount: rt.items.length,
          handoff: null,
          handoffRaw: '',
          stderr: '',
          rawFiles: ['rollout'],
        });
      }
    }

    const etag = `ro:${createHash('sha1').update(etagParts.join('|')).digest('hex').slice(0, 16)}`;
    if (clientEtag && clientEtag === etag) return { unchanged: true, etag };

    turns.sort((a, b) => (Date.parse(a.startedAt || '') || 0) - (Date.parse(b.startedAt || '') || 0));
    turns.forEach((t, idx) => { t.turnNumber = idx + 1; });

    const runningTurn = turns.findLast((t) => t.effectiveState === 'running');
    const latest = turns[turns.length - 1];
    return {
      unchanged: false,
      etag,
      run: {
        ...entry,
        gateDir,
        gate: gateSummary(gateFiles, true),
        gateSignature: gateFiles.signature,
        ...runSettingsMeta(turns, runningTurn),
        turnsCount: turns.length,
        state: runningTurn?.state || latest?.state || entry.state,
        effectiveState: runningTurn?.effectiveState || latest?.effectiveState || entry.effectiveState,
      },
      turns,
    };
  }

  const statusRecords = readStatusRecordsInDir(entry.runDir);
  if (statusRecords.length === 0) return { error: 'missing-files' };

  // Single manifest drives both ETag and actual reads (fixes ETag drift & PID liveness detection).
  const manifests = statusRecords.map(({ file, data }, idx) => {
    const { effectiveState, isAlive } = computeTurnEffectiveState(data);
    const files = resolveTurnFiles(entry.runDir, file.turnId, data, idx === 0);
    return { turnId: file.turnId, file, data, effectiveState, isAlive, files };
  });

  const rolloutsBySession = new Map();
  let hadRolloutReadFailure = false;
  const rolloutStateParts = [];

  for (const m of manifests) {
    if (!isConfirmedSessionStatus(m.data)) continue;
    const sid = m.data.session_id.toLowerCase();
    if (m.files.rollout && !rolloutsBySession.has(sid)) {
      const parsed = await parseRolloutJsonl(m.files.rollout);
      if (parsed.ok) {
        rolloutsBySession.set(sid, { path: m.files.rollout, parsed, desktopUrl: m.data.desktop_url || `codex://threads/${sid}` });
        rolloutStateParts.push(`rollout:${sid}:${parsed.stamp}`);
        for (let i = 0; i < parsed.turns.length; i++) {
          const stInfo = classifyRolloutTurnState(parsed.turns[i], i === parsed.turns.length - 1, parsed.mtimeMs);
          rolloutStateParts.push(`rs:${sid}:${i}:${stInfo.effectiveState}`);
        }
      } else {
        hadRolloutReadFailure = true;
      }
    }
  }

  // Never emit a cacheable ETag when a rollout transiently failed to read so the next poll self-heals.
  const etag = hadRolloutReadFailure ? '' : buildManifestAndEtag(manifests, [...rolloutStateParts, gateFiles.signature]);
  if (etag && clientEtag && clientEtag === etag) {
    return { unchanged: true, etag };
  }

  const consumedRolloutBySession = new Map();
  const loopTurns = [];

  for (let idx = 0; idx < manifests.length; idx++) {
    const { turnId, data, effectiveState, files } = manifests[idx];
    const workDir = data.effective_work_dir || data.worktree_path || data.work_dir || entry.workDir || '';
    const confirmed = isConfirmedSessionStatus(data);
    const sid = confirmed ? data.session_id.toLowerCase() : null;

    let promptText = '';
    let promptSource = 'none';
    if (files.prompt) {
      const txt = readFullUtf8(files.prompt);
      if (txt) {
        promptText = txt;
        promptSource = files.promptSource;
      }
    }

    const handoffRaw = files.handoff ? (readFullUtf8(files.handoff) || '') : '';
    let handoff = data.handoff || null;
    if (!handoff && handoffRaw.trim()) {
      try { handoff = JSON.parse(handoffRaw); } catch {}
    }

    const parsedEvents = files.events
      ? parseEventsIncremental(files.events, workDir, handoffRaw.trim())
      : { items: [], usage: null, eventCount: 0, hasReasoning: false, enteredTurn: false };

    const confirmedAppServer = data.engine === 'app-server' && confirmed;
    const enteredCodexTurn = parsedEvents.enteredTurn || data.state === 'finished' || data.exit_code === 0;
    let rolloutTurn = null;
    const matchedRolloutTurns = [];
    if (sid && (enteredCodexTurn || confirmedAppServer) && rolloutsBySession.has(sid)) {
      if (!consumedRolloutBySession.has(sid)) consumedRolloutBySession.set(sid, new Set());
      const consumed = consumedRolloutBySession.get(sid);
      const allRolloutTurns = rolloutsBySession.get(sid).parsed.turns;
      const recordedTurnIds = Array.isArray(data.turn_ids)
        ? new Set(data.turn_ids.filter((id) => typeof id === 'string' && id.trim()))
        : null;

      // Consume every native rollout turn recorded by this attempt (including interrupt + FollowUp replacement turns).
      if (recordedTurnIds && recordedTurnIds.size > 0) {
        for (let i = 0; i < allRolloutTurns.length; i++) {
          if (consumed.has(i)) continue;
          const rt = allRolloutTurns[i];
          if (rt.codexTurnId && recordedTurnIds.has(rt.codexTurnId)) {
            consumed.add(i);
            matchedRolloutTurns.push(rt);
          }
        }
      }
      if (matchedRolloutTurns.length > 0) {
        rolloutTurn = matchedRolloutTurns[matchedRolloutTurns.length - 1];
      } else if (enteredCodexTurn && (!recordedTurnIds || recordedTurnIds.size === 0)) {
        // Only fall back to prompt/timestamp matching for legacy attempts without native turn_ids.
        rolloutTurn = matchRolloutTurn(
          allRolloutTurns,
          consumed,
          { promptText, startedAt: data.started_at, finishedAt: data.finished_at },
        );
        if (rolloutTurn) matchedRolloutTurns.push(rolloutTurn);
      }
    }

    if (!promptText && matchedRolloutTurns[0]?.promptText) {
      promptText = matchedRolloutTurns[0].promptText;
      promptSource = 'rollout';
    }

    let effective = null;
    if (enteredCodexTurn || confirmedAppServer) {
      const statusEff = settingsOrNull(data.effective);
      if (!rolloutTurn) {
        effective = statusEff;
      } else if (confirmedAppServer || data.state === 'finished') {
        effective = settingsOrNull({ ...(statusEff || {}), ...(rolloutTurn.settings || {}) });
      } else {
        effective = rolloutTurn.effective;
      }
    }

    const combinedRolloutReasonings = matchedRolloutTurns.flatMap((rt) => rt.reasonings || []);

    const stderr = files.stderr ? (readFullUtf8(files.stderr) || '').trim() : '';

    const rawFiles = [];
    if (files.status) rawFiles.push('status');
    if (files.prompt) rawFiles.push('prompt');
    if (files.events && statInfo(files.events)?.size > 0) rawFiles.push('events');
    if (files.handoff && handoffRaw.trim()) rawFiles.push('handoff');
    if (files.stderr && stderr) rawFiles.push('stderr');
    if (files.rollout) rawFiles.push('rollout');

    loopTurns.push({
      turnId,
      turnNumber: 0,
      source: 'codex_loop',
      mode: data.mode || (turnId.startsWith('resume') ? 'resume' : 'exec'),
      taskKind: data.task_kind || entry.taskKind,
      requestedMode: data.requested_mode || null,
      state: data.state || 'unknown',
      effectiveState,
      exitCode: data.exit_code ?? null,
      sessionId: sid,
      attemptedSessionId: !confirmed ? (data.attempted_session_id || data.session_id || null) : null,
      desktopUrl: sid ? (data.desktop_url || `codex://threads/${sid}`) : null,
      startedAt: data.started_at || null,
      finishedAt: data.finished_at || null,
      effective,
      effectiveSource: effective ? (rolloutTurn?.effective ? 'rollout' : 'status') : null,
      requested: requestedSettings(data),
      engine: data.engine || null,
      activeTurnId: data.active_turn_id || null,
      worktreePath: data.worktree_path || null,
      controlEvents: Array.isArray(data.control_events) ? data.control_events : [],
      usage: data.usage || parsedEvents.usage || null,
      errorKind: data.error_kind || null,
      errors: Array.isArray(data.errors) ? data.errors : [],
      promptText,
      promptSource,
      items: parsedEvents.items,
      reasonings: !parsedEvents.hasReasoning && combinedRolloutReasonings.length ? combinedRolloutReasonings : [],
      eventCount: parsedEvents.eventCount,
      handoff: decorateHandoffFileUris(handoff, workDir),
      handoffRaw,
      stderr,
      rawFiles,
    });
  }

  // Merge unconsumed Codex Desktop turns in true chronological order (preserving interleaved desktop replies).
  const desktopTurns = [];
  for (const [sid, wrap] of rolloutsBySession.entries()) {
    const consumed = consumedRolloutBySession.get(sid) || new Set();
    for (let i = 0; i < wrap.parsed.turns.length; i++) {
      if (consumed.has(i)) continue;
      const rt = wrap.parsed.turns[i];
      const stInfo = classifyRolloutTurnState(rt, i === wrap.parsed.turns.length - 1, wrap.parsed.mtimeMs);
      desktopTurns.push({
        turnId: `desktop-${sid}-${i + 1}`,
        turnNumber: 0,
        source: 'codex_desktop',
        mode: 'desktop',
        taskKind: 'desktop',
        requestedMode: null,
        state: stInfo.state,
        effectiveState: stInfo.effectiveState,
        exitCode: null,
        sessionId: sid,
        desktopUrl: wrap.desktopUrl,
        startedAt: rt.startedAt,
        finishedAt: rt.finishedAt,
        effective: rt.effective,
        effectiveSource: rt.effective ? 'rollout' : null,
        requested: null,
        usage: null,
        errorKind: null,
        errors: [],
        promptText: rt.promptText,
        promptSource: 'rollout',
        items: rt.items,
        reasonings: [],
        eventCount: rt.items.length,
        handoff: null,
        handoffRaw: '',
        stderr: '',
        rawFiles: ['rollout'],
      });
    }
  }

  const turns = [...loopTurns, ...desktopTurns].sort((a, b) => {
    const ta = Date.parse(a.startedAt || '') || 0;
    const tb = Date.parse(b.startedAt || '') || 0;
    if (ta !== tb) return ta - tb;
    if (a.source !== b.source) return a.source === 'codex_loop' ? -1 : 1;
    return a.turnId.localeCompare(b.turnId);
  });
  turns.forEach((t, idx) => { t.turnNumber = idx + 1; });

  const runningTurn = loopTurns.findLast((t) => t.effectiveState === 'running')
    || turns.findLast((t) => t.effectiveState === 'running');
  const latestLoopTurn = loopTurns[loopTurns.length - 1];
  const latestConfirmedTurn = [...loopTurns].reverse().find((t) => t.sessionId);

  const runMeta = {
    ...entry,
    gateDir,
    gate: gateSummary(gateFiles, true),
    gateSignature: gateFiles.signature,
    ...runSettingsMeta(turns, runningTurn),
    turnsCount: turns.length,
    state: runningTurn?.state || latestLoopTurn?.state || entry.state,
    effectiveState: runningTurn?.effectiveState || latestLoopTurn?.effectiveState || entry.effectiveState,
    sessionId: latestConfirmedTurn?.sessionId || entry.sessionId,
    desktopUrl: latestConfirmedTurn?.desktopUrl || entry.desktopUrl,
  };

  return { unchanged: false, etag, run: runMeta, turns };
}

async function readTextRange(path, offset, limit) {
  const safeOffset = Math.max(0, Number.isFinite(offset) ? Math.floor(offset) : 0);
  const safeLimit = Math.min(MAX_RAW_LIMIT_BYTES, Math.max(4096, Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_RAW_LIMIT_BYTES));

  if (isZstdFile(path)) {
    // Stream-decompress and slice UTF-8 bytes safely across [safeOffset, safeOffset + safeLimit).
    const fileStream = createReadStream(path);
    const decomp = zlib.createZstdDecompress();
    fileStream.on('error', (err) => decomp.destroy(err));
    fileStream.pipe(decomp);
    const chunks = [];
    let totalBytes = 0;
    let collected = 0;
    try {
      for await (const buf of decomp) {
        const chunkStart = totalBytes;
        const chunkEnd = totalBytes + buf.length;
        totalBytes = chunkEnd;
        if (chunkEnd <= safeOffset || collected >= safeLimit) continue;
        const sliceStart = Math.max(0, safeOffset - chunkStart);
        const sliceEnd = Math.min(buf.length, sliceStart + (safeLimit - collected));
        if (sliceEnd > sliceStart) {
          chunks.push(buf.subarray(sliceStart, sliceEnd));
          collected += sliceEnd - sliceStart;
        }
      }
    } finally {
      fileStream.destroy();
    }
    const rawBuf = Buffer.concat(chunks);
    const trimmedBuf = trimIncompleteUtf8Tail(rawBuf, safeOffset + collected < totalBytes);
    const nextOffset = safeOffset + trimmedBuf.length;
    return {
      content: trimmedBuf.toString('utf8'),
      offset: safeOffset,
      nextOffset,
      totalBytes,
      hasMore: nextOffset < totalBytes,
      truncated: safeOffset > 0 || nextOffset < totalBytes,
      decompressed: true,
    };
  }

  const st = statInfo(path);
  if (!st?.isFile) return null;
  if (st.size === 0 || safeOffset >= st.size) {
    return { content: '', offset: safeOffset, nextOffset: safeOffset, totalBytes: st.size, hasMore: false, truncated: safeOffset > 0, decompressed: false };
  }

  const toRead = Math.min(safeLimit, st.size - safeOffset);
  let fd;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.allocUnsafe(toRead);
    const bytesRead = readSync(fd, buf, 0, toRead, safeOffset);
    const slice = trimIncompleteUtf8Tail(buf.subarray(0, bytesRead), safeOffset + bytesRead < st.size);
    const nextOffset = safeOffset + slice.length;
    return {
      content: slice.toString('utf8'),
      offset: safeOffset,
      nextOffset,
      totalBytes: st.size,
      hasMore: nextOffset < st.size,
      truncated: safeOffset > 0 || nextOffset < st.size,
      decompressed: false,
    };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
    }
  }
}

function trimIncompleteUtf8Tail(buf, hasMoreBytes) {
  if (!hasMoreBytes || buf.length === 0) return buf;
  // Walk back at most 3 bytes if ending inside a multi-byte UTF-8 sequence.
  let i = buf.length - 1;
  let cont = 0;
  while (i >= 0 && cont < 3 && (buf[i] & 0xc0) === 0x80) {
    i--;
    cont++;
  }
  if (i < 0) return buf;
  const lead = buf[i];
  const expected =
    (lead & 0x80) === 0 ? 1 :
    (lead & 0xe0) === 0xc0 ? 2 :
    (lead & 0xf0) === 0xe0 ? 3 :
    (lead & 0xf8) === 0xf0 ? 4 : 1;
  const actual = buf.length - i;
  return actual < expected ? buf.subarray(0, i) : buf;
}

export async function readRawFile(entry, turnId, kind, offset = 0, limit = DEFAULT_RAW_LIMIT_BYTES) {
  if (!entry) return { error: 'run-not-found' };
  const allowedKinds = new Set(['status', 'events', 'handoff', 'stderr', 'prompt', 'rollout', 'gate', 'third_party_review', 'third_party_log']);
  if (!allowedKinds.has(kind)) return { error: 'invalid-kind' };

  if (kind === 'gate' || kind === 'third_party_review' || kind === 'third_party_log') {
    const filename = kind === 'gate' ? (turnId || 'gate-state.json') : turnId;
    const valid = kind === 'gate'
      ? filename === 'gate-state.json'
      : kind === 'third_party_review'
        ? typeof filename === 'string' && REVIEW_FILE_RE.test(filename)
        : typeof filename === 'string' && REVIEW_LOG_RE.test(filename);
    if (!valid) return { error: 'file-not-found' };
    const gateDir = resolveGateDir(entry);
    const path = resolveContainedFile(gateDir, join(gateDir, filename));
    if (!path) return { error: 'file-not-found' };
    const range = await readTextRange(path, offset, limit);
    return range ? { filename, path, kind, ...range } : { error: 'file-not-found' };
  }

  if (kind === 'rollout') {
    let target = null;
    const desktopMatch = DESKTOP_TURN_RE.exec(String(turnId || ''));
    if (desktopMatch) {
      const sid = desktopMatch[1].toLowerCase();
      const confirmed = (entry.confirmedSessions || []).find((s) => s.sessionId === sid);
      if (!confirmed) return { error: 'file-not-found' };
      target = resolveRolloutBySessionId(sid, confirmed.nativeSession);
    } else if (!entry.rolloutOnly && SAFE_TURN_ID_RE.test(String(turnId || ''))) {
      const statusFiles = listStatusFilesInDir(entry.runDir);
      const matched = statusFiles.find((sf) => sf.turnId === turnId);
      if (!matched) return { error: 'file-not-found' };
      const statusData = readCachedJson(matched.path);
      if (!isConfirmedSessionStatus(statusData)) return { error: 'file-not-found' };
      target = resolveRolloutBySessionId(statusData.session_id, statusData.native_session);
    }
    if (!target) return { error: 'file-not-found' };
    const range = await readTextRange(target, offset, limit);
    if (!range) return { error: 'file-not-found' };
    return { filename: basename(target), path: target, kind, ...range };
  }

  if (entry.rolloutOnly || !SAFE_TURN_ID_RE.test(String(turnId || ''))) {
    return { error: 'file-not-found' };
  }

  const ordered = readStatusRecordsInDir(entry.runDir);
  const turnIdx = ordered.findIndex((x) => x.file.turnId === turnId);
  if (turnIdx === -1) return { error: 'file-not-found' };

  const files = resolveTurnFiles(entry.runDir, turnId, ordered[turnIdx].data, turnIdx === 0);
  const target = files[kind];
  if (!target) return { error: 'file-not-found' };

  const range = await readTextRange(target, offset, limit);
  if (!range) return { error: 'file-not-found' };
  return { filename: basename(target), path: target, kind, ...range };
}
