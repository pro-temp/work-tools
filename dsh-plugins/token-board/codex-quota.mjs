// Codex quota snapshot and window sample, ported from Token Pulse 0.1.30
// (src-tauri/src/lib.rs and compaction_usage.rs). Rebuild local samples from logs
// on refresh, including the percentage transitions used for cross-device estimates.
// Only whitelisted metadata is decoded: timestamps, token counters, model, service tier,
// rate limits, session/fork identity and compaction response ids. Lines without one of
// the record markers below (messages, tool calls, instructions) are never parsed.
import { createReadStream } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';

const QUOTA_SCAN_BYTES = 1024 * 1024;
const QUOTA_CANDIDATE_LIMIT = 256;
const RECORD_MAX_BYTES = 256 * 1024;
const MAX_WINDOW_MINUTES = 31 * 24 * 60;
const MAX_RESETS_AT = 253_402_300_799;
const WEEK_MINUTES = 10_080;
const MAX_SNAPSHOT_GAP_SECONDS = 30 * 60;
const RESET_TOLERANCE_SECONDS = 60;
const MIN_CURRENT_INTERVALS = 3;
const SPARK_MODEL = 'gpt-5.3-codex-spark';
const RECORD_MARKERS = ['"session_meta"', '"turn_context"', '"token_count"', '"thread_settings_applied"', '"token_usage_record"', '"compacted"'];
const USAGE_FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens', 'reasoning_output_tokens', 'total_tokens'];
const ZERO_USAGE = Object.freeze(Object.fromEntries(USAGE_FIELDS.map(field => [field, 0])));

// ---------------------------------------------------------------------------
// Typed decoding (mirrors the serde structs; a type mismatch rejects the record)

class DecodeError extends Error {}
const reject = () => { throw new DecodeError(); };
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const optional = (value, check) => (value === undefined || value === null ? null : check(value));
const string = value => (typeof value === 'string' ? value : reject());
const unsigned = value => (Number.isInteger(value) && value >= 0 ? value : reject());
const integer = value => (Number.isInteger(value) ? value : reject());
const defaultString = value => (value === undefined ? '' : string(value));

function decodeUsage(value) {
  return optional(value, usage => {
    if (!isObject(usage)) reject();
    return Object.fromEntries(USAGE_FIELDS.map(field => [field, usage[field] === undefined ? 0 : unsigned(usage[field])]));
  });
}

function decodeWindow(value) {
  return optional(value, window => {
    if (!isObject(window) || typeof window.used_percent !== 'number') reject();
    return { used_percent: window.used_percent, window_minutes: unsigned(window.window_minutes), resets_at: integer(window.resets_at) };
  });
}

export function decodeEvent(raw) {
  try {
    if (!isObject(raw) || !isObject(raw.payload)) reject();
    const payload = raw.payload;
    return {
      timestamp: defaultString(raw.timestamp),
      ordinal: optional(raw.ordinal, unsigned),
      type: defaultString(raw.type),
      payload: {
        type: optional(payload.type, string),
        info: optional(payload.info, info => {
          if (!isObject(info)) reject();
          return { total: decodeUsage(info.total_token_usage), last: decodeUsage(info.last_token_usage) };
        }),
        rateLimits: optional(payload.rate_limits, limits => {
          if (!isObject(limits)) reject();
          return {
            limit_id: optional(limits.limit_id, string), limit_name: optional(limits.limit_name, string),
            plan_type: optional(limits.plan_type, string),
            primary: decodeWindow(limits.primary), secondary: decodeWindow(limits.secondary),
          };
        }),
        session_id: optional(payload.session_id, string), id: optional(payload.id, string),
        model: optional(payload.model, string), forked_from_id: optional(payload.forked_from_id, string),
        forked_from_ordinal_exclusive: optional(payload.forked_from_ordinal_exclusive, unsigned),
        model_provider: optional(payload.model_provider, string),
        service_tier: optional(payload.thread_settings, settings => {
          if (!isObject(settings)) reject();
          return optional(settings.service_tier, string);
        }),
        response_id: optional(payload.response_id, string),
        compaction_response_id: optional(payload.compaction_response_id, string),
        usage: decodeUsage(payload.usage), thread_token_usage: decodeUsage(payload.thread_token_usage),
      },
    };
  } catch (error) {
    if (error instanceof DecodeError) return null;
    throw error;
  }
}

const RFC3339 = /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}:\d{2}:\d{2})(?:\.(\d+))?([Zz]|[+-]\d{2}:\d{2})$/;

// Returns whole seconds plus a nanosecond-precision BigInt key for exact ordering.
export function parseTime(text) {
  const match = RFC3339.exec(text);
  if (match === null) return null;
  const milliseconds = Date.parse(`${match[1]}T${match[2]}${match[4].toUpperCase()}`);
  if (!Number.isFinite(milliseconds)) return null;
  const unix = Math.floor(milliseconds / 1000);
  const nanos = Number((match[3] ?? '').slice(0, 9).padEnd(9, '0'));
  return { unix, key: BigInt(unix) * 1_000_000_000n + BigInt(nanos) };
}

const recordType = event => (event.payload.type === 'session_meta' || event.payload.type === 'turn_context' ? event.payload.type : event.type);
const isTokenCountEvent = event => (event.type === '' || event.type === 'event_msg') && event.payload.type === 'token_count';
const countsTowardQuota = model => model === null || model.trim().toLowerCase() !== SPARK_MODEL;
const hasModel = model => model !== null && model.trim() !== '';

// ---------------------------------------------------------------------------
// Token usage arithmetic

export function validUsage(usage) {
  return USAGE_FIELDS.every(field => Number.isSafeInteger(usage[field]))
    && usage.cached_input_tokens + usage.cache_write_input_tokens <= usage.input_tokens
    && usage.reasoning_output_tokens <= usage.output_tokens;
}

export function usageDelta(current, previous) {
  if (USAGE_FIELDS.some(field => current[field] < previous[field])) return null;
  return Object.fromEntries(USAGE_FIELDS.map(field => [field, current[field] - previous[field]]));
}

const usageEqual = (left, right) => (left === null || right === null ? left === right : USAGE_FIELDS.every(field => left[field] === right[field]));
const usageKey = usage => (usage === null ? '-' : USAGE_FIELDS.map(field => usage[field]).join(':'));
const pairKey = event => `${usageKey(event.usage)}|${usageKey(event.last)}`;

export function addUsage(total, usage) {
  const sum = Object.fromEntries(USAGE_FIELDS.map(field => [field, total[field] + usage[field]]));
  if (!validUsage(sum)) throw new Error('Codex Token 超出安全整数范围或计数关系无效');
  return sum;
}

function addDaily(day, usage) {
  const sum = {
    tokens: day.tokens + usage.total_tokens, input_tokens: day.input_tokens + usage.input_tokens,
    cached_input_tokens: day.cached_input_tokens + usage.cached_input_tokens,
    cache_write_input_tokens: day.cache_write_input_tokens + usage.cache_write_input_tokens,
    output_tokens: day.output_tokens + usage.output_tokens, reasoning_output_tokens: day.reasoning_output_tokens + usage.reasoning_output_tokens,
  };
  if (Object.values(sum).some(value => !Number.isSafeInteger(value))) throw new Error('Codex 每日 Token 超出安全整数范围');
  return sum;
}

const emptyDaily = () => ({ tokens: 0, input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0 });
const dailyAsUsage = day => ({ ...day, total_tokens: day.tokens });

function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Log files, session headers and the quota snapshot

export function sessionsDirectory(codexHome) {
  const home = codexHome !== '' ? codexHome : process.env.CODEX_HOME;
  if (home) return basename(home) === 'sessions' ? home : join(home, 'sessions');
  return join(process.env.USERPROFILE || process.env.HOME, '.codex', 'sessions');
}

const pathKey = path => resolve(path).replaceAll('\\', '/').toLowerCase();

export async function listCodexLogs(directory) {
  const files = [];
  async function walk(current) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); }
    catch (error) {
      if (current === directory && error.code === 'ENOENT') return;
      throw new Error(`无法读取 Codex 会话目录：${error.message}`);
    }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.jsonl')) {
        // Windows keeps mtime at its open-time value while Codex appends through an open handle;
        // the change time follows each append, so the later of the two is the last activity.
        const stats = await stat(path);
        files.push({ path, key: pathKey(path), activityUnix: Math.floor(Math.max(stats.mtimeMs, stats.ctimeMs) / 1000) });
      }
    }
  }
  await walk(directory);
  return files.sort((left, right) => right.activityUnix - left.activityUnix);
}

function headerFromLine(line) {
  if (!line.includes('"session_meta"')) return null;
  let event;
  try { event = decodeEvent(JSON.parse(line)); } catch { return null; }
  if (event === null || recordType(event) !== 'session_meta') return null;
  const sessionId = event.payload.id ?? event.payload.session_id;
  if (sessionId === null) return null;
  return {
    sessionId, modelProvider: event.payload.model_provider,
    parentSessionId: event.payload.forked_from_id, forkedFromOrdinalExclusive: event.payload.forked_from_ordinal_exclusive,
  };
}

// Searches the first 64 lines within 256 KiB, reading in steps until session_meta is found.
export async function readSessionHeader(path) {
  let handle;
  try {
    handle = await open(path, 'r');
    const buffer = Buffer.alloc(RECORD_MAX_BYTES);
    let filled = 0;
    let checked = 0;
    let lines = 0;
    while (filled < RECORD_MAX_BYTES) {
      const { bytesRead } = await handle.read(buffer, filled, Math.min(32 * 1024, RECORD_MAX_BYTES - filled), filled);
      filled += bytesRead;
      const atEnd = bytesRead === 0 || filled === RECORD_MAX_BYTES;
      for (;;) {
        const newline = buffer.indexOf(0x0a, checked);
        if (newline < 0 || newline >= filled) break;
        const header = headerFromLine(buffer.toString('utf8', checked, newline));
        checked = newline + 1;
        lines += 1;
        if (header !== null) return header;
        if (lines === 64) return null;
      }
      if (atEnd) return checked < filled ? headerFromLine(buffer.toString('utf8', checked, filled)) : null;
    }
    return null;
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
}

// One scan reads each header once, shared by the snapshot search and the window sample.
const headerReader = () => {
  const headers = new Map();
  return path => {
    if (!headers.has(path)) headers.set(path, readSessionHeader(path));
    return headers.get(path);
  };
};

function validQuotaWindow(window) {
  return Number.isFinite(window.used_percent) && window.used_percent >= 0 && window.used_percent <= 100
    && window.window_minutes >= 1 && window.window_minutes <= MAX_WINDOW_MINUTES
    && window.resets_at >= 1 && window.resets_at <= MAX_RESETS_AT && window.resets_at >= window.window_minutes * 60;
}

function quotaPool(limitId) {
  const id = limitId?.trim() ?? '';
  if (id === '') return 'legacy';
  return id.toLowerCase() === 'codex' ? 'standard' : null;
}

export function quotaCandidateFromLine(line) {
  if (!line.includes('"rate_limits"')) return null;
  let event;
  try { event = decodeEvent(JSON.parse(line)); } catch { return null; }
  return quotaCandidate(event);
}

function quotaCandidate(event) {
  if (event === null || !isTokenCountEvent(event) || event.payload.rateLimits === null) return null;
  const limits = event.payload.rateLimits;
  const pool = quotaPool(limits.limit_id);
  if (pool === null || limits.primary === null || !validQuotaWindow(limits.primary) || (limits.secondary !== null && !validQuotaWindow(limits.secondary))) return null;
  const observed = parseTime(event.timestamp);
  if (observed === null) return null;
  return {
    observed, pool,
    snapshot: { observedAt: event.timestamp, limitId: limits.limit_id, limitName: limits.limit_name, planType: limits.plan_type, primary: limits.primary, secondary: limits.secondary },
  };
}

const utf8 = new TextDecoder('utf-8', { fatal: true });

// Reads backwards in 1 MiB blocks. Records over 256 KiB are skipped without buffering them.
export async function quotaCandidatesInFile(path, nowUnix) {
  let handle;
  try {
    handle = await open(path, 'r');
    let end = (await handle.stat()).size;
    let standard = null;
    let legacy = null;
    let suffix = Buffer.alloc(0);
    let oversized = false;
    const block = Buffer.alloc(QUOTA_SCAN_BYTES);
    while (end > 0) {
      const start = Math.max(0, end - QUOTA_SCAN_BYTES);
      const { bytesRead } = await handle.read(block, 0, end - start, start);
      if (bytesRead !== end - start) return [];
      const fragments = [];
      let lineEnd = bytesRead;
      for (let index = bytesRead - 1; index >= 0; index -= 1) {
        if (block[index] === 0x0a) { fragments.push(block.subarray(index + 1, lineEnd)); lineEnd = index; }
      }
      fragments.push(block.subarray(0, lineEnd));
      for (let index = 0; index < fragments.length; index += 1) {
        const fragment = fragments[index];
        oversized ||= suffix.length + fragment.length > RECORD_MAX_BYTES;
        const line = !oversized && suffix.length > 0 ? Buffer.concat([fragment, suffix]) : fragment;
        if (index === fragments.length - 1 && start > 0) {
          suffix = oversized ? Buffer.alloc(0) : Buffer.from(line);
          break;
        }
        if (!oversized) {
          let text = null;
          try { text = utf8.decode(line); } catch { /* invalid UTF-8 cannot be a quota record */ }
          const candidate = text === null ? null : quotaCandidateFromLine(text);
          if (candidate !== null && candidate.observed.unix <= nowUnix + 60) {
            const latest = candidate.pool === 'standard' ? standard : legacy;
            if (latest === null || candidate.observed.key > latest.observed.key) {
              if (candidate.pool === 'standard') standard = candidate; else legacy = candidate;
            }
          }
        }
        suffix = Buffer.alloc(0);
        oversized = false;
      }
      // A normal log returns after its tail block; only another pool or a large body continues backwards.
      if (standard !== null) break;
      end = start;
    }
    return [standard, legacy].filter(candidate => candidate !== null);
  } catch {
    return [];
  } finally {
    await handle?.close();
  }
}

export async function findLatestQuota(files, nowUnix, readHeader = readSessionHeader) {
  let latest = null;
  let legacy = null;
  for (const file of files.slice(0, QUOTA_CANDIDATE_LIMIT)) {
    if (latest !== null && file.activityUnix < latest.observed.unix) break;
    // A custom endpoint can emit limit_id=codex too; only openai sessions are official quota.
    if ((await readHeader(file.path))?.modelProvider !== 'openai') continue;
    for (const candidate of await quotaCandidatesInFile(file.path, nowUnix)) {
      const current = candidate.pool === 'standard' ? latest : legacy;
      if (current === null || candidate.observed.key > current.observed.key) {
        if (candidate.pool === 'standard') latest = candidate; else legacy = candidate;
      }
    }
  }
  return (latest ?? legacy)?.snapshot ?? null;
}

export const estimateWindow = snapshot => (snapshot.secondary?.window_minutes === WEEK_MINUTES ? snapshot.secondary : snapshot.primary);

// ---------------------------------------------------------------------------
// Session parsing

function tokenCountFromEvent(event) {
  if (!isTokenCountEvent(event)) return null;
  const time = parseTime(event.timestamp);
  const info = event.payload.info;
  if (time === null || info === null || info.total === null) return null;
  if (!validUsage(info.total) || (info.last !== null && !validUsage(info.last))) return null;
  return { ordinal: event.ordinal, time, timestamp: event.timestamp, usage: info.total, last: info.last };
}

function fingerprint(token) {
  if (token.last === null) return null;
  return [token.timestamp, ...USAGE_FIELDS.map(field => token.usage[field]), ...USAGE_FIELDS.map(field => token.last[field])].join(':');
}

const responseId = value => (value === null || value.trim() === '' ? null : value.trim());

function normalizeRecordUsage(usage) {
  const normalized = usage.total_tokens === 0 ? { ...usage, total_tokens: usage.input_tokens + usage.output_tokens } : usage;
  return validUsage(normalized) ? normalized : null;
}

// Pairs token_usage_record responses with compacted markers; returns false on invalid records.
class CompactionScanner {
  requests = new Map();
  markers = new Map();
  latestResponse = null;
  previous = null;

  observe(event, model, serviceTier) {
    if (event.type === 'compacted') {
      const id = responseId(event.payload.compaction_response_id);
      if (id !== null) {
        let time = null;
        if (event.timestamp !== '') {
          const parsed = parseTime(event.timestamp);
          if (parsed === null) return false;
          time = parsed;
        }
        if (!this.markers.has(id)) this.markers.set(id, time);
      }
    } else if (event.type === 'token_usage_record') {
      const id = responseId(event.payload.response_id);
      if (id === null || event.payload.usage === null) return true;
      const usage = normalizeRecordUsage(event.payload.usage);
      if (usage === null) return false;
      let threadUsage = null;
      if (event.payload.thread_token_usage !== null) {
        threadUsage = normalizeRecordUsage(event.payload.thread_token_usage);
        if (threadUsage === null) return false;
      }
      const time = parseTime(event.timestamp);
      if (time === null) return false;
      const requestModel = event.payload.model ?? model;
      this.latestResponse = id;
      const existing = this.requests.get(id);
      if (existing !== undefined) return usageEqual(existing.sample.usage, usage);
      this.requests.set(id, {
        sample: { timestamp: event.timestamp, ordinal: event.ordinal, unix: time.unix, key: time.key, model: requestModel, serviceTier, usage, last: null, fingerprint: null, counts: countsTowardQuota(requestModel) },
        threadUsage, coverage: null,
      });
    } else if (isTokenCountEvent(event) && event.payload.info?.total) {
      const total = event.payload.info.total;
      // Coverage follows the quota counter path: resets and first counters without last usage add nothing.
      const credited = this.previous !== null ? usageDelta(total, this.previous) : event.payload.info.last;
      if (credited !== null && countsTowardQuota(model) && credited.total_tokens > 0) {
        const pending = this.latestResponse === null ? undefined : this.requests.get(this.latestResponse);
        if (pending !== undefined && pending.coverage === null && (usageEqual(credited, pending.sample.usage) || usageEqual(pending.threadUsage, total))) {
          pending.coverage = { timestamp: event.timestamp, usage: credited };
        }
      }
      this.previous = total;
    }
    return true;
  }

  finish() {
    return [...this.requests].filter(([id]) => this.markers.has(id)).map(([id, pending]) => ({
      responseId: id, sample: pending.sample, coverage: pending.coverage, matchedAt: this.markers.get(id),
    }));
  }
}

// After compression a zero-delta counter can replace last usage with the remaining context size.
function isContextRefresh(previous, current, compactions) {
  const last = current.last;
  if (last === null || last.total_tokens === 0 || USAGE_FIELDS.some(field => field !== 'total_tokens' && last[field] !== 0)) return false;
  return compactions.some(compaction => previous.key < compaction.sample.key && compaction.sample.key <= current.key
    && (compaction.matchedAt === null || compaction.matchedAt.key <= current.key));
}

// Reads the file prefix present at scan start, so concurrent appends cannot tear the view.
export async function parseSession(path, key) {
  const { size } = await stat(path);
  let sessionId = null;
  let parentSessionId = null;
  let forkedOrdinal = null;
  let model = null;
  let serviceTier = null;
  let startedUnix = null;
  const events = [];
  const observations = [];
  const compactions = new CompactionScanner();
  if (size > 0) {
    const lines = createInterface({ input: createReadStream(path, { end: size - 1 }), crlfDelay: Infinity });
    for await (const line of lines) {
      if (!RECORD_MARKERS.some(marker => line.includes(marker))) continue;
      let event = null;
      try { event = decodeEvent(JSON.parse(line)); } catch { /* handled below */ }
      if (event === null) {
        if ((line.includes('"token_count"') && line.includes('"total_token_usage"')) || (line.includes('"token_usage_record"') && line.includes('"usage"'))) return null;
        continue;
      }
      const type = recordType(event);
      if (type === 'session_meta' && sessionId === null) {
        sessionId = event.payload.id ?? event.payload.session_id;
        parentSessionId = event.payload.forked_from_id;
        forkedOrdinal = event.payload.forked_from_ordinal_exclusive;
        model = event.payload.model;
        startedUnix = parseTime(event.timestamp)?.unix ?? null;
      }
      if (type === 'turn_context') model = event.payload.model ?? model;
      if (event.payload.type === 'thread_settings_applied' && event.payload.service_tier !== null) {
        serviceTier = Buffer.byteLength(event.payload.service_tier) <= 64 ? event.payload.service_tier : null;
      }
      const hasUsage = isTokenCountEvent(event) && event.payload.info?.total != null;
      if (!compactions.observe(event, model, serviceTier)) return null;
      // A rate-limit update can repeat the last counter or have no usage at all.
      // Keep it separate so the indexes used for fork verification never change.
      if (event.payload.rateLimits !== null && countsTowardQuota(model)) {
        const candidate = quotaCandidate(event);
        if (candidate !== null) observations.push({ index: events.length, ...candidate });
      }
      const token = tokenCountFromEvent(event);
      if (token === null) {
        if (hasUsage) return null;
        continue;
      }
      // rate_limits may describe another pool; the active model owns the tokens.
      events.push({
        timestamp: token.timestamp, ordinal: token.ordinal, unix: token.time.unix, key: token.time.key,
        model, serviceTier, usage: token.usage, last: token.last, fingerprint: fingerprint(token), counts: countsTowardQuota(model),
      });
    }
  }
  sessionId ??= basename(path).replace(/\.[^.]*$/, '').split('-').at(-1);
  return { path, key, sessionId, parentSessionId, forkedOrdinal, model, startedUnix, events, observations, compactions: compactions.finish() };
}

// ---------------------------------------------------------------------------
// Fork lineage

function forkPrefixLength(child, parent) {
  if (child.length === 0) return 0;
  const limit = Math.min(child.length, parent.length);
  let common = 0;
  while (common < limit) {
    if (child[common].fingerprint === null || parent[common].fingerprint === null) return null;
    if (child[common].fingerprint !== parent[common].fingerprint) break;
    common += 1;
  }
  return common > 0 ? common : null;
}

function forkPrefixFromOrdinal(child, boundary) {
  if (boundary === null) return null;
  let inherited = 0;
  for (const event of child) {
    if (event.ordinal === null) return null;
    if (event.ordinal > boundary) break;
    inherited += 1;
  }
  return inherited;
}

function verifiedForkPrefix(child, parentEvents) {
  const ordinalBoundary = forkPrefixFromOrdinal(child.events, child.forkedOrdinal);
  if (ordinalBoundary === null) return forkPrefixLength(child.events, parentEvents);
  if (ordinalBoundary === 0) return 0;
  const length = forkPrefixLength(child.events, parentEvents);
  return length !== null && length >= ordinalBoundary ? ordinalBoundary : null;
}

// Some forks replay inherited statistics at creation without ordinals. Infer a prefix only
// from a creation-time burst matching both cumulative and last-usage vectors.
function replayedForkPrefix(child, parent) {
  if (child.parentSessionId !== parent.sessionId || child.forkedOrdinal !== null || child.startedUnix === null) return null;
  const started = child.startedUnix;
  const burstEnd = started + 2;
  let common = 0;
  let distinct = 0;
  let previous = null;
  const limit = Math.min(child.events.length, parent.events.length);
  for (let index = 0; index < limit; index += 1) {
    const childEvent = child.events[index];
    const parentEvent = parent.events[index];
    if (!usageEqual(childEvent.usage, parentEvent.usage) || !usageEqual(childEvent.last, parentEvent.last)) break;
    if (childEvent.unix < started || childEvent.unix > burstEnd || parentEvent.unix > started || childEvent.last === null
      || (childEvent.model !== null && parentEvent.model !== null && childEvent.model !== parentEvent.model)) return null;
    if (previous === null) distinct += Number(childEvent.usage.total_tokens > 0);
    else {
      const delta = usageDelta(childEvent.usage, previous);
      if (delta === null) return null;
      distinct += Number(delta.total_tokens > 0);
    }
    previous = childEvent.usage;
    common += 1;
  }
  return distinct >= 3 || (distinct > 0 && shortReplayedContinuation(child, parent, common, burstEnd)) ? common : null;
}

// Early subagents can inherit only one or two statistics: require ALL pre-creation parent
// statistics to match, then at least three new, consistent increments after the burst.
function shortReplayedContinuation(child, parent, common, burstEnd) {
  const started = child.startedUnix;
  const replayedAt = parseTime(child.events[0].timestamp)?.key;
  if (replayedAt === undefined || common === 0 || common > child.events.length || common > parent.events.length
    || child.events.length - common < 3 || !(parent.startedUnix !== null && parent.startedUnix < started)
    || parent.events.slice(common).some(event => event.key <= replayedAt)
    || child.events.slice(0, common).some((left, index) => {
      const right = parent.events[index];
      return !hasModel(left.model) || left.model !== right.model || left.key !== replayedAt || right.key > replayedAt;
    })) return false;
  const parentUsage = new Set(parent.events.map(pairKey));
  let previous = child.events[common - 1];
  let advancing = 0;
  for (const event of child.events.slice(common)) {
    const delta = usageDelta(event.usage, previous.usage);
    if (delta === null || event.unix <= burstEnd || !hasModel(event.model)
      || (previous.ordinal !== null && event.ordinal !== null && previous.ordinal >= event.ordinal) || !(previous.key < event.key)) return false;
    if (delta.total_tokens === 0) {
      if (!usageEqual(event.usage, previous.usage) || (!usageEqual(event.last, previous.last) && !isContextRefresh(previous, event, child.compactions))) return false;
    } else if (!usageEqual(event.last, delta) || parentUsage.has(pairKey(event))) return false;
    else advancing += 1;
    previous = event;
  }
  return advancing >= 3;
}

function inheritedForkMatch(child, parent) {
  if (child.parentSessionId !== parent.sessionId) return null;
  const verified = verifiedForkPrefix(child, parent.events);
  if (verified !== null) return { boundary: verified, method: 'verified' };
  const replayed = replayedForkPrefix(child, parent);
  return replayed === null ? null : { boundary: replayed, method: 'replayed' };
}

// A missing inherited prefix alone is not evidence of independent accounting: require a
// complete growing stream after the creation burst and no statistical overlap with parents.
function independentlyCountedFork(child, parents) {
  if (child.forkedOrdinal !== null || child.events.length < 3 || parents.length === 0 || child.startedUnix === null) return false;
  const started = child.startedUnix;
  const first = child.events[0];
  if (first.unix <= started + 2 || first.usage.total_tokens === 0 || !usageEqual(first.last, first.usage)
    || child.events.some(event => !hasModel(event.model))) return false;
  let distinct = 1;
  for (let index = 1; index < child.events.length; index += 1) {
    const [previous, current] = [child.events[index - 1], child.events[index]];
    const delta = usageDelta(current.usage, previous.usage);
    if (delta === null || (previous.ordinal !== null && current.ordinal !== null && previous.ordinal >= current.ordinal) || !(previous.key < current.key)) return false;
    if (delta.total_tokens === 0) {
      if (!usageEqual(current.usage, previous.usage) || (!usageEqual(current.last, previous.last) && !isContextRefresh(previous, current, child.compactions))) return false;
    } else if (!usageEqual(current.last, delta)) return false;
    else distinct += 1;
  }
  if (distinct < 3) return false;
  const childUsage = new Set(child.events.map(pairKey));
  return parents.every(parent => parent.events.length > 0 && child.parentSessionId === parent.sessionId && parent.sessionId !== child.sessionId
    && parent.startedUnix !== null && parent.startedUnix < started && !parent.events.some(event => childUsage.has(pairKey(event))));
}

function resolveFork(info, candidates, sources) {
  if (candidates.length === 0) return { reason: 'missingParent' };
  const parents = candidates.map(key => sources.get(key));
  if (parents.includes(undefined)) return { reason: 'parentUnavailable' };
  const matches = candidates.flatMap((key, index) => {
    const match = inheritedForkMatch(info, parents[index]);
    return match === null ? [] : [{ parentKey: key, ...match }];
  });
  if (matches.length > 1) return { reason: 'ambiguousParent' };
  if (matches.length === 1) return matches[0];
  // All parent candidates were checked; an independent count selects no parent file.
  if (independentlyCountedFork(info, parents)) return { parentKey: null, boundary: 0, method: 'independent' };
  return { reason: 'unverifiedFork' };
}

// ---------------------------------------------------------------------------
// Window aggregation

const endOfSecond = unix => BigInt(unix) * 1_000_000_000n + 999_999_999n;

export function effectiveEvents(events, forkBoundary, windowStart, observedUnix, cutoffKey = endOfSecond(observedUnix)) {
  let previous = null;
  const effective = [];
  events.forEach((event, index) => {
    const previousUnknown = previous === null;
    const delta = previous === null ? null : usageDelta(event.usage, previous);
    const reset = previous !== null && delta === null;
    const inWindow = index >= forkBoundary && event.unix >= windowStart && event.key <= cutoffKey;
    previous = event.usage;
    if (!inWindow || reset || !event.counts) return;
    const usage = delta ?? (previousUnknown ? event.last : null);
    if (usage !== null) effective.push({ ...event, usage, last: null });
  });
  return effective;
}

function aggregateDays(events, days = new Map()) {
  for (const event of events) {
    const date = localDateKey(new Date(event.unix * 1000));
    days.set(date, addDaily(days.get(date) ?? emptyDaily(), event.usage));
  }
  return days;
}

function buildEntry(info, boundary, method, windowStart, observedUnix, cutoffKey) {
  try {
    const effective = effectiveEvents(info.events, boundary, windowStart, observedUnix, cutoffKey);
    const days = aggregateDays(effective);
    const sampled = effective.reduce((total, event) => addUsage(total, event.usage), ZERO_USAGE);
    return { info, boundary, effective, days, sampled, method };
  } catch {
    return null;
  }
}

// The original request owns a copied compression. Keep identities even when a parent's
// cumulative counter already covered it or it predates the window.
function windowCompactions(entries, headers, windowStart, cutoffKey) {
  const originals = new Map();
  const covered = new Set();
  for (const [key, entry] of entries) {
    const counted = entry.info.compactions.some(usage => usage.coverage !== null) && headers.get(key)?.modelProvider === 'openai'
      ? new Set(entry.effective.filter(event => event.usage.total_tokens > 0).map(event => `${event.timestamp}|${usageKey(event.usage)}`))
      : new Set();
    for (const usage of entry.info.compactions) {
      if (usage.coverage !== null && counted.has(`${usage.coverage.timestamp}|${usageKey(usage.coverage.usage)}`)) covered.add(usage.responseId);
      const original = originals.get(usage.responseId);
      if (original === undefined || usage.sample.key < original.usage.sample.key) originals.set(usage.responseId, { key, usage });
    }
  }
  const result = new Map();
  for (const { key, usage } of originals.values()) {
    const sample = usage.sample;
    if (sample.unix < windowStart || sample.key > cutoffKey
      || !sample.counts || sample.usage.total_tokens === 0
      || (usage.matchedAt !== null && usage.matchedAt.key > cutoffKey) || covered.has(usage.responseId)) continue;
    if (!result.has(key)) result.set(key, []);
    result.get(key).push({ ...sample, last: null, counts: true });
  }
  return result;
}

function firstWindowActivity(info, windowStart) {
  const times = [
    ...info.events.filter(event => event.counts && event.unix >= windowStart).map(event => event.unix),
    ...info.compactions.filter(usage => usage.sample.counts && usage.sample.usage.total_tokens > 0 && usage.sample.unix >= windowStart)
      .map(usage => Math.max(usage.sample.unix, usage.matchedAt === null ? usage.sample.unix : usage.matchedAt.unix)),
  ];
  return times.length === 0 ? null : Math.min(...times);
}

function fillDailyDates(days, windowStart, observedUnix) {
  if (observedUnix - windowStart > MAX_WINDOW_MINUTES * 60) return;
  const start = new Date(windowStart * 1000);
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const end = localDateKey(new Date(observedUnix * 1000));
  for (let key = localDateKey(day); key <= end; day.setDate(day.getDate() + 1), key = localDateKey(day)) {
    if (!days.has(key)) days.set(key, emptyDaily());
  }
}

export async function collectWindowSample(files, windowStart, observedUnix, signal, {
  readHeader = readSessionHeader, parsed = new Map(), target = null, cutoffKey = endOfSecond(observedUnix),
} = {}) {
  const selected = target === null ? null : estimateWindow(target);
  const current = selected !== null && windowStart === selected.resets_at - selected.window_minutes * 60;
  // Include the possible leading minute while locating the boundary. Only
  // the chosen window contributes tokens, pricing events and daily totals.
  const scanStart = current ? windowStart - RESET_TOLERANCE_SECONDS : windowStart;
  const headers = new Map();
  for (const file of files) {
    signal?.throwIfAborted();
    const header = await readHeader(file.path);
    if (header !== null) headers.set(file.key, header);
  }
  const sessionIndex = new Map();
  const childIndex = new Map();
  const push = (map, id, key) => { if (!map.has(id)) map.set(id, []); map.get(id).push(key); };
  for (const [key, header] of headers) {
    push(sessionIndex, header.sessionId, key);
    if (header.parentSessionId !== null) push(childIndex, header.parentSessionId, key);
  }
  // A Rust cold build reads every file. A file last active before the window cannot hold
  // window events, so only recent files and their complete fork families are parsed.
  const recent = new Map(files.filter(file => file.activityUnix >= scanStart).map(file => [file.key, file.activityUnix]));
  const candidates = new Set(recent.keys());
  const pending = [...candidates];
  while (pending.length > 0) {
    const header = headers.get(pending.pop());
    if (header === undefined) continue;
    const related = [...(header.parentSessionId === null ? [] : sessionIndex.get(header.parentSessionId) ?? []), ...(childIndex.get(header.sessionId) ?? [])];
    for (const key of related) if (!candidates.has(key)) { candidates.add(key); pending.push(key); }
  }
  const sources = new Map();
  for (const file of files) {
    if (!candidates.has(file.key)) continue;
    signal?.throwIfAborted();
    if (!parsed.has(file.key)) {
      try { parsed.set(file.key, await parseSession(file.path, file.key)); }
      catch { parsed.set(file.key, null); } // recorded as readFailed
    }
    const info = parsed.get(file.key);
    if (info !== null) sources.set(file.key, info);
  }

  const sourceKeys = [...sources.keys()].sort();
  const resolutions = new Map();
  const failureReasons = new Map();
  const sourceChildren = new Map();
  for (const key of sourceKeys) {
    const info = sources.get(key);
    const resolution = info.parentSessionId === null ? { parentKey: null, boundary: 0, method: null }
      : resolveFork(info, sessionIndex.get(info.parentSessionId) ?? [], sources);
    if (resolution.reason !== undefined) { failureReasons.set(key, resolution.reason); continue; }
    if (resolution.parentKey !== null) push(sourceChildren, resolution.parentKey, key);
    resolutions.set(key, resolution);
  }
  const queue = sourceKeys.filter(key => resolutions.get(key)?.parentKey === null);
  // Traverse verified families parent-first. An orphan or inherited prefix
  // cannot vote on the reset time, even when it replays many observations.
  for (const key of queue) queue.push(...(sourceChildren.get(key) ?? []));
  if (current) {
    const reset = cycleReset(queue, sources, resolutions, headers, target, scanStart, observedUnix, cutoffKey);
    windowStart = reset - selected.window_minutes * 60;
    if (reset !== selected.resets_at) {
      const field = selected === target.secondary ? 'secondary' : 'primary';
      target = { ...target, [field]: { ...selected, resets_at: reset } };
    }
  }
  const entries = new Map();
  for (const key of queue) {
    const resolution = resolutions.get(key);
    if (resolution.parentKey !== null && !entries.has(resolution.parentKey)) continue;
    const entry = buildEntry(sources.get(key), resolution.boundary, resolution.method, windowStart, observedUnix, cutoffKey);
    if (entry === null) { failureReasons.set(key, 'invalidUsage'); continue; }
    entries.set(key, entry);
  }

  const omittedReasons = {};
  for (const key of [...candidates].sort()) {
    if (entries.has(key) || headers.get(key)?.modelProvider !== 'openai') continue;
    const info = sources.get(key);
    const parseFailed = info === undefined && recent.has(key) && recent.get(key) >= windowStart;
    const first = info === undefined ? null : firstWindowActivity(info, windowStart);
    if (!parseFailed && !(first !== null && first <= observedUnix)) continue;
    const reason = failureReasons.get(key) ?? (info === undefined ? 'readFailed' : 'parentUnavailable');
    omittedReasons[reason] = (omittedReasons[reason] ?? 0) + 1;
  }

  const compactions = windowCompactions(new Map([...entries].sort(([left], [right]) => (left < right ? -1 : 1))), headers, windowStart, cutoffKey);
  let usage = ZERO_USAGE;
  const days = new Map();
  const pricingEvents = [];
  const observations = [];
  let includedSessions = 0;
  let replayedForks = 0;
  let independentForks = 0;
  for (const key of [...entries.keys()].sort()) {
    // Other providers stay available for lineage checks but never count as official usage.
    if (headers.get(key)?.modelProvider !== 'openai') continue;
    const entry = entries.get(key);
    for (const observation of entry.info.observations) {
      if (observation.index >= entry.boundary && observation.observed.unix >= windowStart && observation.observed.key <= cutoffKey) {
        observations.push(observation);
      }
    }
    const independent = compactions.get(key) ?? [];
    if (entry.sampled.total_tokens > 0 || independent.length > 0) {
      includedSessions += 1;
      replayedForks += Number(entry.method === 'replayed');
      independentForks += Number(entry.method === 'independent');
      pricingEvents.push(...entry.effective);
    }
    usage = addUsage(usage, entry.sampled);
    for (const [date, day] of entry.days) days.set(date, addDaily(days.get(date) ?? emptyDaily(), dailyAsUsage(day)));
    aggregateDays(independent, days);
    for (const event of independent) { usage = addUsage(usage, event.usage); pricingEvents.push(event); }
  }
  fillDailyDates(days, windowStart, observedUnix);
  return {
    windowStart, target,
    ...(target === null ? { intervals: [], incompleteIntervals: [] } : measureIntervals(observations, pricingEvents, target, windowStart)),
    sample: {
      usage, omittedReasons, omittedSessions: Object.values(omittedReasons).reduce((sum, count) => sum + count, 0),
      includedSessions, replayedForks, independentForks,
      pricingEvents: pricingEvents.map(event => ({ timestamp: event.timestamp, model: event.model, serviceTier: event.serviceTier, usage: event.usage })),
    },
    dailyUsage: [...days].sort(([left], [right]) => (left < right ? -1 : 1)).map(([date, day]) => ({
      date, tokens: day.tokens, inputTokens: day.input_tokens, cachedInputTokens: day.cached_input_tokens,
      cacheWriteInputTokens: day.cache_write_input_tokens, outputTokens: day.output_tokens, reasoningOutputTokens: day.reasoning_output_tokens,
    })),
  };
}

// ---------------------------------------------------------------------------
// Snapshot and estimate

function sameQuotaWindow(observation, target) {
  const window = estimateWindow(observation.snapshot);
  const selected = estimateWindow(target);
  return observation.pool === quotaPool(target.limitId) && observation.snapshot.planType === target.planType
    && (window === observation.snapshot.secondary) === (selected === target.secondary)
    && window.window_minutes === selected.window_minutes;
}

// Most frequent reset second in the active cycle. Resolve ties by timestamp,
// independent of session order. Never move the anchor from one record to the next.
function cycleReset(keys, sources, resolutions, headers, target, scanStart, observedUnix, cutoffKey) {
  const selected = estimateWindow(target);
  const counts = new Map();
  let winner = selected.resets_at;
  let most = 0;
  for (const key of keys) {
    if (headers.get(key)?.modelProvider !== 'openai') continue;
    const { boundary } = resolutions.get(key);
    for (const observation of sources.get(key).observations) {
      const { observed, index } = observation;
      if (index < boundary || observed.unix < scanStart || observed.key > cutoffKey || !sameQuotaWindow(observation, target)) continue;
      const reset = estimateWindow(observation.snapshot).resets_at;
      if (Math.abs(reset - selected.resets_at) > RESET_TOLERANCE_SECONDS || observedUnix >= reset
        || observed.unix < reset - selected.window_minutes * 60) continue;
      const count = (counts.get(reset) ?? 0) + 1;
      counts.set(reset, count);
      if (count > most || (count === most && reset < winner)) {
        winner = reset;
        most = count;
      }
    }
  }
  return winner;
}

// Merge all local sessions before measuring (anchor, observation]. Repeated
// percentages keep accumulating usage. A gap or skipped step starts a new run:
// there is no way to assign the missing percentage to this computer.
function measureIntervals(observations, events, target, windowStart) {
  const selected = estimateWindow(target);
  const duration = selected.window_minutes * 60;
  const currentStart = selected.resets_at - duration;
  const historical = windowStart !== currentStart;
  const ordered = [...events].sort((a, b) => Number(a.key - b.key));
  observations.sort((a, b) => Number(a.observed.key - b.observed.key));
  const intervals = [];
  const incompleteIntervals = [];
  let cursor = 0;
  let cumulative = 0;
  let anchor = null;
  let previous = null;
  let incompleteReason = null;
  for (const observation of observations) {
    const { observed, snapshot } = observation;
    const window = estimateWindow(snapshot);
    // Match a fixed boundary, never a moving chain of near-equal timestamps.
    // A prior cycle may have ended before this one started.
    const reference = historical && previous !== null ? previous.reset : historical ? currentStart : selected.resets_at;
    const reset = Math.abs(window.resets_at - reference) <= RESET_TOLERANCE_SECONDS ? reference : window.resets_at;
    if (!sameQuotaWindow(observation, target) || (historical ? reset > currentStart : reset !== selected.resets_at)
      || observed.unix < reset - duration || observed.unix >= reset) {
      previous = null;
      continue;
    }
    while (cursor < ordered.length && ordered[cursor].key <= observed.key) {
      cumulative += ordered[cursor++].usage.total_tokens;
    }
    const percent = window.used_percent;
    const point = { reset, percent, cumulative, unix: observed.unix, at: snapshot.observedAt };
    // Concurrent sessions can repeat an older snapshot. Do not count the
    // recovery to an already observed percentage as another interval.
    if (previous !== null && reset === previous.reset && percent < previous.percent) {
      anchor = null;
      continue;
    }
    // After an interruption, the first observed level can be almost spent.
    // Only the next crossing gives us a reliable starting point.
    if (previous === null || reset !== previous.reset) {
      incompleteReason = percent > 0 && observed.unix - (reset - duration) > MAX_SNAPSHOT_GAP_SECONDS ? 'lateStart' : null;
      anchor = point;
    } else if (observed.unix - previous.unix > MAX_SNAPSHOT_GAP_SECONDS) {
      incompleteReason = 'gap';
      anchor = point;
    } else if (percent - previous.percent > 1 + 1e-9) {
      incompleteReason = 'jump';
      anchor = point;
    } else if (anchor === null) {
      anchor = point;
    } else if (percent - anchor.percent >= 1 - 1e-9) {
      const tokens = cumulative - anchor.cumulative;
      if (tokens > 0) {
        // Fractional progress can span more than one point. Keep the actual
        // count for the table and use only the normalized rate for estimates.
        const row = {
          fromPercent: anchor.percent, toPercent: percent, startedAt: anchor.at, endedAt: point.at,
          tokens, historical,
        };
        if (incompleteReason === null) intervals.push({ ...row, tokensPerPercent: tokens / (percent - anchor.percent) });
        else if (!historical) incompleteIntervals.push({ ...row, incompleteReason });
      }
      incompleteReason = null;
      anchor = point;
    }
    previous = point;
  }
  return { intervals, incompleteIntervals };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function summarizeIntervals(current, history, omitted) {
  const intervals = [...history, ...current].reverse();
  if (intervals.length === 0) return null;
  const rates = intervals.map(interval => interval.tokensPerPercent);
  const tokensPerPercent = median(rates);
  const spread = median(rates.map(rate => Math.abs(rate - tokensPerPercent))) / tokensPerPercent;
  // This label describes the consistency of local observations, not a coverage guarantee.
  const confidence = omitted || current.length < MIN_CURRENT_INTERVALS || spread > 0.5 ? 'low'
    : current.length >= 5 && spread <= 0.25 ? 'high' : 'medium';
  return { tokensPerPercent, intervals, intervalCount: intervals.length, historicalIntervals: history.length, confidence };
}

const publicWindow = window => (window === null ? null : { usedPercent: window.used_percent, windowMinutes: window.window_minutes, resetsAt: window.resets_at });

function unavailableReason(snapshot, windowStart, nowUnix) {
  const observed = parseTime(snapshot.observedAt).unix;
  const window = estimateWindow(snapshot);
  if (observed < windowStart || observed >= window.resets_at || observed > nowUnix + 60) return '额度快照时间与周期窗口不一致，无法可靠估算';
  if (nowUnix >= window.resets_at) return '本地额度快照的周期已过期；使用 Codex 完成一次请求后手动刷新';
  return null;
}

// Returns the public snapshot without an estimate plus the window sample to price.
export async function scanCodexQuota({ codexHome = '', nowUnix = Math.floor(Date.now() / 1000), snapshot: override = null, signal } = {}) {
  const files = await listCodexLogs(sessionsDirectory(codexHome));
  const readHeader = headerReader();
  const found = override ?? await findLatestQuota(files, nowUnix, readHeader);
  if (found === null) return null;
  const window = estimateWindow(found);
  const windowStart = window.resets_at - window.window_minutes * 60;
  const snapshot = {
    observedAt: found.observedAt, windowStart, limitId: found.limitId, limitName: found.limitName, planType: found.planType,
    primary: publicWindow(found.primary), secondary: publicWindow(found.secondary),
    estimate: null, estimateError: unavailableReason(found, windowStart, nowUnix), pricingError: null, dailyUsage: [],
  };
  if (snapshot.estimateError !== null) return { snapshot, sample: null };
  try {
    const observed = parseTime(found.observedAt);
    const context = { readHeader, parsed: new Map(), target: found };
    const current = await collectWindowSample(files, windowStart, observed.unix, signal, { ...context, cutoffKey: observed.key });
    const { sample, dailyUsage, intervals, incompleteIntervals, target } = current;
    snapshot.windowStart = current.windowStart;
    snapshot.primary = publicWindow(target.primary);
    snapshot.secondary = publicWindow(target.secondary);
    snapshot.estimateError = unavailableReason(target, current.windowStart, nowUnix);
    if (snapshot.estimateError !== null) return { snapshot, sample: null };
    let history = [];
    if (intervals.length < MIN_CURRENT_INTERVALS) {
      // Reuse this scan's parsed files. Older logs contribute rates only, never
      // daily totals, token counts or pricing events for the active window.
      const previous = await collectWindowSample(files, current.windowStart - window.window_minutes * 60, current.windowStart - 1, signal, { ...context, target });
      if (previous.sample.omittedSessions === 0) history = previous.intervals.slice(intervals.length - MIN_CURRENT_INTERVALS);
    }
    sample.rate = summarizeIntervals(intervals, history, sample.omittedSessions > 0);
    return { snapshot: { ...snapshot, dailyUsage, incompleteIntervals }, sample };
  } catch (error) {
    if (signal?.aborted) throw error;
    return { snapshot: { ...snapshot, estimateError: error.message }, sample: null };
  }
}

// pricing: { costUsd: number|null, unpricedTokens, unpricedModels } from the system CLI.
export function applyEstimate(snapshot, sample, pricing) {
  const usedPercent = (snapshot.secondary?.windowMinutes === WEEK_MINUTES ? snapshot.secondary : snapshot.primary).usedPercent;
  const sampled = sample.usage.total_tokens;
  const rate = sample.rate;
  const local = {
    sampledTokens: sampled, includedSessions: sample.includedSessions, omittedSessions: sample.omittedSessions,
    omittedReasons: sample.omittedReasons, replayedForkSessions: sample.replayedForks, independentForkSessions: sample.independentForks,
    unpricedTokens: pricing.unpricedTokens, unpricedModels: pricing.unpricedModels, sampledCostUsd: pricing.costUsd,
  };
  if (rate === null) return { ...snapshot, pendingSample: local };
  const total = Math.round(rate.tokensPerPercent * 100);
  if (!Number.isSafeInteger(total)) return { ...snapshot, estimateError: '外推结果超出可安全显示的数值范围' };
  const remaining = (100 - usedPercent) / 100;
  // ccusage prices only the local mix for this cycle. Scale that average by
  // the projected tokens, retaining the priced share for partial reports.
  const cost = pricing.costUsd !== null && sampled > pricing.unpricedTokens ? pricing.costUsd * (total / sampled) : null;
  const totalCost = Number.isFinite(cost) ? cost : null;
  return {
    ...snapshot,
    estimate: {
      ...local, ...rate,
      estimatedTotalTokens: total, estimatedRemainingTokens: Math.round(rate.tokensPerPercent * (100 - usedPercent)),
      estimatedTotalCostUsd: totalCost, estimatedRemainingCostUsd: totalCost === null ? null : totalCost * remaining,
    },
  };
}
