// The installed ccusage CLI owns pricing. This module only writes whitelisted window
// statistics into a temporary Codex home and checks the CLI report against the sample.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MISSING_MODEL = '[missing-model]';

// A temporary directory holding the empty ccusage config shared by both reports.
export async function createWorkspace() {
  const root = await mkdtemp(join(tmpdir(), 'token-board-'));
  try {
    await writeFile(join(root, 'ccusage.json'), '{}');
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return { root, config: join(root, 'ccusage.json'), dispose: () => rm(root, { recursive: true, force: true }) };
}

// One session file with a cumulative counter per window increment. A missing model
// never inherits the previous event's model.
export function windowSampleJsonl(events) {
  const records = [{ timestamp: '1970-01-01T00:00:00Z', type: 'session_meta', payload: { id: 'token-board-window', model_provider: 'openai' } }];
  let cumulative = { input_tokens: 0, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 0, reasoning_output_tokens: 0, total_tokens: 0 };
  for (const event of events) {
    if (event.usage.total_tokens === 0) continue;
    cumulative = Object.fromEntries(Object.entries(cumulative).map(([field, value]) => [field, value + event.usage[field]]));
    const model = event.model?.trim() || MISSING_MODEL;
    records.push(
      { timestamp: event.timestamp, type: 'turn_context', payload: { model } },
      { timestamp: event.timestamp, type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { service_tier: event.serviceTier ?? 'unknown' } } },
      { timestamp: event.timestamp, type: 'event_msg', payload: { type: 'token_count', model, info: { total_token_usage: cumulative, last_token_usage: event.usage } } },
    );
  }
  return records.map(record => JSON.stringify(record)).join('\n') + '\n';
}

export async function writeWindowSample(workspace, events, codexHome) {
  await mkdir(join(workspace.root, 'sessions'));
  await writeFile(join(workspace.root, 'sessions', 'window.jsonl'), windowSampleJsonl(events));
  let text;
  try { text = await readFile(join(codexHome, 'config.toml'), 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return;
    throw new Error('无法读取 Codex 服务层级配置，周期金额暂不可用');
  }
  // Only routing metadata survives; credentials and instructions are not copied.
  await writeFile(join(workspace.root, 'config.toml'), sanitizeSpeedConfig(text));
}

export function sanitizeSpeedConfig(text) {
  let document;
  try { document = parseToml(text.replace(/^﻿/, '')); }
  catch { throw new Error('Codex 服务层级配置格式无效，周期金额暂不可用'); }
  const invalid = () => { throw new Error('Codex 服务层级配置格式无效，周期金额暂不可用'); };
  const stringValue = value => (value === undefined ? undefined : typeof value === 'string' ? value : invalid());
  const lines = [];
  const profile = stringValue(document.profile);
  const tier = stringValue(document.service_tier);
  if (profile !== undefined) lines.push(`profile = ${JSON.stringify(profile)}`);
  if (tier !== undefined) lines.push(`service_tier = ${JSON.stringify(tier)}`);
  if (document.profiles !== undefined) {
    if (!isTable(document.profiles)) invalid();
    for (const [name, entry] of Object.entries(document.profiles)) {
      if (!isTable(entry)) invalid();
      const profileTier = stringValue(entry.service_tier);
      if (lines.length > 0) lines.push('');
      lines.push(`[profiles.${/^[A-Za-z0-9_-]+$/.test(name) ? name : JSON.stringify(name)}]`);
      if (profileTier !== undefined) lines.push(`service_tier = ${JSON.stringify(profileTier)}`);
    }
  }
  return lines.length === 0 ? '' : lines.join('\n') + '\n';
}

const isTable = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !(value instanceof TomlScalar);

class TomlScalar {
  constructor(raw) { this.raw = raw; }
}

// Parses the TOML structure needed to locate keys reliably: tables, dotted keys, every
// string form (multi-line strings can contain text that looks like assignments),
// arrays and inline tables. Numbers, dates and booleans are kept as opaque scalars.
export function parseToml(text) {
  let index = 0;
  const root = {};
  let table = root;
  const fail = () => { throw new SyntaxError(`Invalid TOML near offset ${index}`); };
  const peek = (offset = 0) => text[index + offset];
  const skipSpaces = () => { while (peek() === ' ' || peek() === '\t') index += 1; };
  const skipComment = () => { if (peek() === '#') while (index < text.length && peek() !== '\n') index += 1; };
  const skipBlankLines = () => {
    for (;;) {
      skipSpaces(); skipComment();
      if (peek() === '\r' && peek(1) === '\n') index += 2;
      else if (peek() === '\n') index += 1;
      else return;
    }
  };
  const endOfLine = () => {
    skipSpaces(); skipComment();
    if (index >= text.length) return;
    if (peek() === '\r' && peek(1) === '\n') index += 2;
    else if (peek() === '\n') index += 1;
    else fail();
  };
  const escape = () => {
    const char = text[index + 1];
    const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };
    if (char in simple) { index += 2; return simple[char]; }
    const length = char === 'u' ? 4 : char === 'U' ? 8 : char === 'x' ? 2 : 0;
    const hex = text.slice(index + 2, index + 2 + length);
    if (length === 0 || !/^[0-9A-Fa-f]+$/.test(hex) || hex.length !== length) fail();
    index += 2 + length;
    return String.fromCodePoint(Number.parseInt(hex, 16));
  };
  const basicString = () => {
    if (text.startsWith('"""', index)) {
      index += 3;
      if (peek() === '\r' && peek(1) === '\n') index += 2; else if (peek() === '\n') index += 1;
      let value = '';
      for (;;) {
        if (index >= text.length) fail();
        if (text.startsWith('"""', index)) {
          let quotes = 3;
          while (peek(quotes) === '"' && quotes < 5) quotes += 1;
          value += '"'.repeat(quotes - 3);
          index += quotes;
          return value;
        }
        if (peek() === '\\') {
          const rest = /^\\[ \t]*\r?\n[\s]*/.exec(text.slice(index, index + 4096));
          if (rest !== null) { index += rest[0].length; continue; }
          value += escape();
        } else { value += peek(); index += 1; }
      }
    }
    index += 1;
    let value = '';
    for (;;) {
      const char = peek();
      if (char === undefined || char === '\n') fail();
      if (char === '"') { index += 1; return value; }
      if (char === '\\') value += escape(); else { value += char; index += 1; }
    }
  };
  const literalString = () => {
    if (text.startsWith("'''", index)) {
      index += 3;
      if (peek() === '\r' && peek(1) === '\n') index += 2; else if (peek() === '\n') index += 1;
      const end = text.indexOf("'''", index);
      if (end < 0) fail();
      let close = end + 3;
      while (text[close] === "'" && close < end + 5) close += 1;
      const value = text.slice(index, close - 3);
      index = close;
      return value;
    }
    const end = text.indexOf("'", index + 1);
    const newline = text.indexOf('\n', index + 1);
    if (end < 0 || (newline >= 0 && newline < end)) fail();
    const value = text.slice(index + 1, end);
    index = end + 1;
    return value;
  };
  const key = () => {
    const parts = [];
    for (;;) {
      skipSpaces();
      if (peek() === '"') parts.push(basicString());
      else if (peek() === "'") parts.push(literalString());
      else {
        const match = /^[A-Za-z0-9_-]+/.exec(text.slice(index, index + 1024));
        if (match === null) fail();
        parts.push(match[0]);
        index += match[0].length;
      }
      skipSpaces();
      if (peek() !== '.') return parts;
      index += 1;
    }
  };
  const value = () => {
    skipSpaces();
    const char = peek();
    if (char === '"') return basicString();
    if (char === "'") return literalString();
    if (char === '[') {
      index += 1;
      const items = [];
      for (;;) {
        skipBlankLines();
        if (peek() === ']') { index += 1; return items; }
        items.push(value());
        skipBlankLines();
        if (peek() === ',') { index += 1; continue; }
        if (peek() === ']') { index += 1; return items; }
        fail();
      }
    }
    if (char === '{') {
      index += 1;
      const inline = {};
      skipSpaces();
      if (peek() === '}') { index += 1; return inline; }
      for (;;) {
        const path = key();
        if (peek() !== '=') fail();
        index += 1;
        assign(inline, path, value());
        skipSpaces();
        if (peek() === ',') { index += 1; continue; }
        if (peek() === '}') { index += 1; return inline; }
        fail();
      }
    }
    const match = /^[^\s,\]}#]+/.exec(text.slice(index, index + 1024));
    if (match === null) fail();
    index += match[0].length;
    return new TomlScalar(match[0]);
  };
  const descend = (target, name) => {
    if (!(name in target)) target[name] = {};
    const next = target[name];
    if (Array.isArray(next) && next.length > 0 && isTable(next.at(-1))) return next.at(-1);
    if (!isTable(next)) fail();
    return next;
  };
  function assign(target, path, item) {
    let current = target;
    for (const name of path.slice(0, -1)) current = descend(current, name);
    const last = path.at(-1);
    if (Object.hasOwn(current, last)) fail();
    current[last] = item;
  }
  for (;;) {
    skipBlankLines();
    if (index >= text.length) return root;
    if (peek() === '[') {
      const array = peek(1) === '[';
      index += array ? 2 : 1;
      const path = key();
      if (array ? !text.startsWith(']]', index) : peek() !== ']') fail();
      index += array ? 2 : 1;
      let current = root;
      for (const name of path.slice(0, -1)) current = descend(current, name);
      const last = path.at(-1);
      if (array) {
        if (!(last in current)) current[last] = [];
        if (!Array.isArray(current[last])) fail();
        table = {};
        current[last].push(table);
      } else {
        table = descend(current, last);
      }
      endOfLine();
      continue;
    }
    const path = key();
    if (peek() !== '=') fail();
    index += 1;
    assign(table, path, value());
    endOfLine();
  }
}

const tokenCount = (row, field) => {
  const value = row[field];
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('系统 ccusage 周期计价返回了无效的 Token 数值');
  return value;
};

// Accepts the CLI amount only when its token classes equal the local window sample.
export function applyWindowReport(usage, report) {
  const totals = report?.totals;
  if (totals === null || typeof totals !== 'object') throw new Error('系统 ccusage 周期计价缺少汇总');
  if (tokenCount(totals, 'totalTokens') !== usage.total_tokens
    || tokenCount(totals, 'inputTokens') !== usage.input_tokens - usage.cached_input_tokens - usage.cache_write_input_tokens
    || tokenCount(totals, 'cacheReadTokens') !== usage.cached_input_tokens
    || tokenCount(totals, 'cacheCreationTokens') !== usage.cache_write_input_tokens
    || tokenCount(totals, 'outputTokens') !== usage.output_tokens) {
    throw new Error('系统 ccusage 周期计价的 Token 与本地窗口样本不一致，金额暂不可用');
  }
  const cost = totals.costUSD;
  if (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0) throw new Error('系统 ccusage 周期计价返回了无效的金额');
  if (!Array.isArray(report.daily)) throw new Error('系统 ccusage 周期计价缺少模型明细');
  let tokens = 0;
  let unpriced = 0;
  const models = new Set();
  for (const day of report.daily) {
    if (day === null || typeof day.models !== 'object' || day.models === null) throw new Error('系统 ccusage 周期计价缺少模型明细');
    for (const [model, row] of Object.entries(day.models)) {
      const count = tokenCount(row, 'totalTokens');
      tokens += count;
      if (row.missingPricing !== undefined && typeof row.missingPricing !== 'boolean') throw new Error('系统 ccusage 返回了无效的未定价标记');
      if (row.missingPricing === true) { unpriced += count; models.add(model); }
    }
  }
  if (tokens !== usage.total_tokens) throw new Error('系统 ccusage 周期模型明细与窗口样本不一致');
  return {
    costUsd: tokens > unpriced ? cost : null,
    unpricedTokens: unpriced,
    unpricedModels: [...models].sort(),
  };
}
