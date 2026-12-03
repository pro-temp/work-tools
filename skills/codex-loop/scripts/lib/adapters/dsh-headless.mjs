import { readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { nonblank, readOptional } from '../review-io.mjs';
import { inconclusive, normalizeReceipt } from '../review-receipt.mjs';
import { patchDoctor, resolveExecutable, reviewerPatch, writeTempFiles } from './shared.mjs';

const dshWindowsPath = 'D:\\Program Files\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd';

function commandFor(r, configDir) {
  const fallback = !r.command && process.platform === 'win32' ? [dshWindowsPath] : [];
  return resolveExecutable(r.command ?? 'dsh', configDir, fallback);
}

// Existing rows supplied by @deepseek-ai/dsh-base. Cordis treats an optional name as an assertion.
const llmPlugins = new Map([
  ['agent-default-model', '@deepseek-ai/dsh-agent-default-model'],
  ['llm-pi-ai', '@deepseek-ai/dsh-llm-pi-ai'],
  ['llm-deepseek', '@deepseek-ai/dsh-llm-deepseek-api-key'],
  ['llm-deepseek-account', '@deepseek-ai/dsh-llm-deepseek-account'],
]);

function dshHome(extraEnv) {
  const root = [extraEnv?.DSH_HOME, process.env.DSH_HOME].find((value) => value?.trim()) ?? join(homedir(), '.dsh');
  return /^~(?:[/\\]|$)/.test(root) ? join(homedir(), root.slice(2)) : resolve(root);
}

// In a flow mapping, only commas outside quoted values and nested collections separate fields.
function* flowFields(text) {
  let depth = 0;
  let start = 1;
  for (const { 0: token, index } of text.matchAll(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|(?<!\S)#[^\r\n]*|[[\]{},]/g)) {
    if (depth === 1 && (token === ',' || token === '}')) {
      yield text.slice(start, index).replace(/^(?:\s|#[^\r\n]*)+/, '');
      start = index + 1;
    }
    if (token === '{' || token === '[') depth++;
    if (token === '}' || token === ']') {
      depth--;
      if (!depth) return;
    }
  }
}

// Read only direct fields. Keep each block value's indented children together.
function mappingFields(text) {
  const fields = new Map();
  const indent = /^([ ]*)(?=[^\s#])/m.exec(text);
  if (!indent) return fields;
  const body = text.slice(indent.index + indent[1].length);
  const parts = body.startsWith('{') ? flowFields(body) : text.split(new RegExp('(?=^' + indent[1] + '[^\\s#])', 'm'));
  for (const part of parts) {
    const field = /^ *(['"]?)([\w-]+)\1:(?=[\s"'[{]|$)[ \t]*([\s\S]*)$/.exec(part);
    if (field) fields.set(field[2], field[3].replaceAll('\n' + indent[1], '\n'));
  }
  return fields;
}

const yamlEscapes = { 0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r',
  e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };

function foldLines(text) {
  return text.replace(/[ \t]*\r?\n[ \t]*/g, '\n').replace(/\n+/g, (breaks) => breaks.length === 1 ? ' ' : breaks.slice(1));
}

function blockScalar(style, indicators, content) {
  const digit = /[1-9]/.exec(indicators);
  const indent = digit ? Number(digit[0]) : Math.max(1, /^ *(?=\S)/m.exec(content)?.[0].length ?? 1);
  const padding = ' '.repeat(indent);
  const lines = content.split('\n');
  if (lines.at(-1) === '') lines.pop();
  let text = '';
  for (const line of lines) {
    if (line.trim() && !line.startsWith(padding)) break;
    text += line.slice(indent) + '\n';
  }
  if (style === '>') text = text.replace(/^(\S[^\n]*)(\n+)(?=\S)/gm,
    (_, line, breaks) => line + (breaks.length === 1 ? ' ' : breaks.slice(1)));
  if (indicators.includes('+')) return text;
  const stripped = text.replace(/\n+$/, '');
  return stripped && !indicators.includes('-') ? stripped + '\n' : stripped;
}

function scalar(raw = '') {
  const source = raw.trimStart().replace(/\r\n/g, '\n').replace(/^(?:#[^\n]*\n\s*)+/, '');
  const block = /^([|>])([1-9+-]{0,2})[ \t]*(?:#[^\n]*)?(?:\n|$)/.exec(source);
  if (block) return blockScalar(block[1], block[2], source.slice(block[0].length));
  const value = source.trimEnd();
  const single = /^'((?:''|[^'])*)'(?=\s*(?:#|$))/.exec(value);
  if (single) return foldLines(single[1]).replaceAll("''", "'");
  const double = /^"((?:\\[\s\S]|[^"\\])*)"(?=\s*(?:#|$))/.exec(value);
  if (double) return foldLines(double[1].replace(/\\\r?\n[ \t]*/g, '')).replace(/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0abt\tnvfre "/\\N_LP])/g,
    (_, code) => code.length === 1 ? yamlEscapes[code] : String.fromCodePoint(parseInt(code.slice(1), 16)));
  const plain = value.replace(/(?:^|\s+)#[\s\S]*$/, '').trimEnd();
  return /^(?:$|~$|null$|[!*|>])/i.test(plain) ? null : foldLines(plain);
}

function llmEntries(text) {
  const entries = [];
  for (const block of text.replace(/^\uFEFF/, '').split(/(?=^[^\s#])/m)) {
    if (!/^-(?:[ \t]|\r?\n)/.test(block)) continue;
    const fields = mappingFields(' ' + block.slice(1));
    const id = scalar(fields.get('id'));
    if (!llmPlugins.has(id) || fields.has('insert')) continue;
    const name = scalar(fields.get('name'));
    if (name && name !== llmPlugins.get(id)) continue;
    entries.push({ id, block, config: fields.get('config') });
  }
  return entries;
}

export function readDshPatches(reviewer, patch) {
  const home = reviewer.sync_profile ? dshHome(reviewer.extra_env) : null;
  const syncPatch = home && join(home, 'profiles', reviewer.sync_profile, 'cordis.patch.yml');
  const synced = [];
  let reviewText = '';
  try {
    if (syncPatch) {
      synced.push(...llmEntries(readFileSync(syncPatch, 'utf8')));
      // DSH loads home before CLI overlays. Replay its LLM rows after the source profile's rows.
      const homePatch = readOptional(join(home, 'cordis.patch.yml'));
      if (homePatch !== null) synced.push(...llmEntries(homePatch.toString('utf8')));
    }
    if (patch) reviewText = readFileSync(patch, 'utf8');
    const effective = [...synced, ...llmEntries(reviewText)].findLast(
      (entry) => entry.id === 'agent-default-model' && entry.config !== undefined,
    );
    const config = mappingFields(effective?.config ?? '');
    const overlay = synced.map(({ block }) => block.endsWith('\n') ? block : block + '\n').join('');
    return { home, syncPatch, overlay, provider: scalar(config.get('provider')),
      model: scalar(config.get('model')), effort: scalar(config.get('reasoningEffort')) };
  } catch (error) {
    return { home, syncPatch, error };
  }
}

function resolveMetadata(reviewer, { configDir }) {
  const patchPath = reviewerPatch(reviewer, configDir);
  const dsh = readDshPatches(reviewer, patchPath);
  return { model: reviewer.model?.trim() ?? dsh.model ?? null, effort: reviewer.effort?.trim() ?? dsh.effort ?? null,
    refreshWhenLocked: Boolean(reviewer.sync_profile), patchPath, dsh };
}

function sumDshUsage(events) {
  let total = null;
  for (const ev of events) {
    if (ev?.type !== 'status' || ev.phase !== 'step_end' || !ev.usage || typeof ev.usage !== 'object') continue;
    if (!total) total = { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, reasoning_output_tokens: 0 };
    if (Number.isFinite(ev.usage.inputTokens)) total.input_tokens += ev.usage.inputTokens;
    if (Number.isFinite(ev.usage.outputTokens)) total.output_tokens += ev.usage.outputTokens;
    if (Number.isFinite(ev.usage.cacheReadTokens)) total.cached_input_tokens += ev.usage.cacheReadTokens;
    if (Number.isFinite(ev.usage.reasoningTokens)) total.reasoning_output_tokens += ev.usage.reasoningTokens;
  }
  return total;
}

function parseDshDetails(text) {
  const lines = text.trim().split(/\r?\n/).filter((line) => line.trim());
  const events = [];
  let parseError = null;
  for (const line of lines) {
    try { events.push(JSON.parse(line)); } catch (error) { parseError ??= error; }
  }
  if (!events.length) {
    return { receipt: inconclusive('invalid_ndjson', parseError?.message ?? 'Empty output'), raw_output: text.trim() };
  }
  const first = events[0];
  const final = events.at(-1);
  const thinking = events.filter((ev) => ev?.type === 'thinking' && typeof ev.text === 'string' && ev.text.trim())
    .map((ev) => ev.text.trim()).join('\n\n');
  const steps = events.filter((ev) => ev?.type === 'status' && ev.phase === 'step_end').length;
  const tool_calls = events.filter((ev) => ev?.type === 'tool_call').length;
  const reviewer_session_id = nonblank(first?.sessionId) ? first.sessionId : null;
  const details = { thinking, usage: sumDshUsage(events), reviewer_session_id };
  if (steps || tool_calls) details.metrics = { steps, tool_calls };
  if (parseError) {
    const partialText = events.filter((ev) => ev?.type === 'text' && typeof ev.text === 'string').map((ev) => ev.text).join('\n').trim();
    return { receipt: inconclusive('invalid_ndjson', parseError.message), raw_output: partialText, ...details };
  }
  if (events.length < 2 || !reviewer_session_id || reviewer_session_id !== final?.sessionId
    || final.type !== 'final' || final.reason?.kind !== 'completed' || !nonblank(final.text)) {
    const raw_output = typeof final?.text === 'string' && final.text.trim()
      ? final.text.trim()
      : events.filter((ev) => ev?.type === 'text' && typeof ev.text === 'string').map((ev) => ev.text).join('\n').trim();
    return {
      receipt: inconclusive('invalid_session', 'Expected matching sessionId and a completed final event with text'),
      raw_output, ...details,
    };
  }
  return { receipt: normalizeReceipt(final.text), raw_output: final.text.trim(), ...details };
}

function modelOverrideYaml(provider, model, effort) {
  // JSON quoting also escapes newlines. Quote the additional YAML control and line-break characters.
  const quote = (value) => JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufffe\uffff]/g,
    (ch) => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
  return ['- id: agent-default-model', '  config:',
    '    provider: ' + quote(provider),
    '    model: ' + quote(model),
    nonblank(effort) && '    reasoningEffort: ' + quote(effort),
  ].filter(Boolean).join('\n') + '\n';
}

function observeStdoutLine(line) {
  try { return JSON.parse(line)?.type === 'session'; }
  catch { return false; } // parseDshDetails reports malformed stdout in the receipt.
}

export default {
  allowedFields: ['command', 'permission_mode', 'approval_policy', 'patch_file', 'sync_profile'],
  validate(r, id, { check }) {
    for (const key of ['permission_mode', 'approval_policy', 'patch_file']) {
      if (key in r) check(r[key] === null || nonblank(r[key]), `${id}: invalid ${key}`);
    }
    if (r.sync_profile != null) check(typeof r.sync_profile === 'string' && /^[A-Za-z0-9._-]+$/.test(r.sync_profile)
      && r.sync_profile !== '.' && r.sync_profile !== '..', `${id}: invalid sync_profile`);
  },
  resolveMetadata,
  doctor(r, { configDir }) {
    const command = commandFor(r, configDir);
    if (!r.sync_profile) return patchDoctor(r, configDir, command, command !== null);
    const { patchPath, dsh, model, effort } = resolveMetadata(r, { configDir });
    return { command, patch: patchPath, sync_profile: r.sync_profile, sync_patch: dsh.syncPatch,
      model, effort, available: command !== null && !dsh.error };
  },
  promptHint() {
    return '优先用 read / grep，禁止用 pwsh 执行 git status、git diff、Get-ChildItem、Get-Content 或 Select-String，pwsh 仅用于读取 node_modules 中的指定文件或用 git show 核对历史。';
  },
  prepare(reviewer, { id, input, metadata, configDir, model, effort, runDir, env, prompt }) {
    const { dsh, patchPath } = metadata;
    const override = [input.model, input.effort, reviewer.model, reviewer.effort].some(nonblank);
    if ((dsh.syncPatch || override) && dsh.error) throw dsh.error;
    if (override && (!nonblank(dsh.provider) || !nonblank(model))) {
      throw new Error('DSH overrides require both provider and model. Set agent-default-model.config.provider via sync_profile or patch_file. Set model via -Model, reviewer.model, or the same patch.');
    }
    const command = commandFor(reviewer, configDir);
    if (!command) throw new Error('Executable not found for ' + id);
    // Launcher options (--patch) must precede app arguments (--json, --permission-mode, --approval-policy, -).
    const args = ['--profile', 'headless'];
    let tempDir;
    if (dsh.home) env.DSH_HOME = dsh.home;
    if (dsh.overlay || override) {
      const tempRoot = realpathSync(tmpdir());
      const relativeTemp = relative(realpathSync(runDir), tempRoot);
      if (!isAbsolute(relativeTemp) && relativeTemp !== '..' && !relativeTemp.startsWith('..' + sep)) {
        throw new Error('DSH patches require a system temporary directory outside RunDir');
      }
      const files = [];
      if (dsh.overlay) files.push(['cordis.patch.yml', dsh.overlay]);
      if (override) files.push(['override.patch.yml', modelOverrideYaml(dsh.provider, model, effort)]);
      tempDir = writeTempFiles(join(tempRoot, 'codex-loop-dsh-'), files);
    }
    if (dsh.overlay) args.push('--patch', join(tempDir, 'cordis.patch.yml'));
    if (patchPath) args.push('--patch', patchPath);
    if (override) args.push('--patch', join(tempDir, 'override.patch.yml'));
    args.push('--json');
    for (const [flag, value] of [['--permission-mode', reviewer.permission_mode], ['--approval-policy', reviewer.approval_policy]]) {
      if (value) args.push(flag, value);
    }
    args.push('-');
    return { command, args, stdin: prompt, env, tempDir, observeStdoutLine };
  },
  parseOutput(stdout, stderr) {
    const result = parseDshDetails(stdout);
    result.raw_output ||= stderr.trim();
    return result;
  },
};
