import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { readOptional } from './review-io.mjs';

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
