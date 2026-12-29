import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { validateHandoff } from '../skills/codex-loop/scripts/lib/schema-validate.mjs';
import { repositoryFiles } from './test-all.mjs';

const root = resolve(import.meta.dirname, '..');
const read = path => readFileSync(path, 'utf8');
const ruleLimits = {
  'rules/agents/AGENTS.md': 1069,
  'rules/antigravity/AGENTS.md': 873,
  'agy-plugins/next-step-advisor/rules/AGENTS.md': 1400,
};

// Parse the skill header's block mappings, sequences and string scalar styles.
// Reject unsupported YAML syntax explicitly instead of treating it as a description.
function scalar(text) {
  if (text.startsWith('"')) {
    const match = /^("(?:\\.|[^"\\])*")(?:\s+#.*)?$/.exec(text);
    if (!match) throw new Error('invalid double-quoted YAML scalar');
    return JSON.parse(match[1]);
  }
  if (text.startsWith("'")) {
    const match = /^'((?:''|[^'])*)'(?:\s+#.*)?$/.exec(text);
    if (!match) throw new Error('invalid single-quoted YAML scalar');
    return match[1].replaceAll("''", "'");
  }
  const value = text.replace(/(?:^|\s+)#.*$/, '').trimEnd();
  if (/:(?:\s|$)|^[-?:](?:\s|$)|^[!&*[\]{}|>%@,\x60]/.test(value)) {
    throw new Error('invalid or unsupported YAML plain scalar (quote values containing ": ")');
  }
  if (/^(?:|null|~|true|false|[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?|0x[\da-f]+|0o[0-7]+|[-+]?\.inf|\.nan)$/i.test(value)) {
    return null; // Non-string scalars cannot serve as a skill name or description.
  }
  return value;
}

export function frontmatter(source) {
  const header = /^\uFEFF?---[ \t]*\n([\s\S]*?)^---[ \t]*(?:\n|$)/m;
  const match = header.exec(source.replaceAll('\r\n', '\n'));
  if (!match || match.index !== 0) throw new Error('missing YAML frontmatter delimiters');
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(match[1])) throw new Error('invalid YAML control character');
  const lines = match[1].split('\n');
  const fields = new Map();
  // A stack also validates nested metadata (including sequences of mappings).
  const levels = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:#|$)/.test(lines[i])) continue;
    const [, spaces, body] = /^( *)(.*)$/.exec(lines[i]);
    let indent = spaces.length;
    let field = body;
    if (levels.length && indent < levels.at(-1).indent && !levels.some(level => level.indent === indent)) {
      throw new Error('inconsistent YAML indentation');
    }
    while (levels.length && levels.at(-1).indent > indent) levels.pop();
    const parent = levels.at(-1);
    const list = /^-(?: |$)/.test(body);
    if (!parent || indent > parent.indent) {
      if (parent ? !parent.child : indent !== 0 || list) throw new Error('unexpected YAML indentation');
      levels.push({ indent, list, keys: new Set() });
    }
    let level = levels.at(-1);
    if (level.list !== list) throw new Error('mixed YAML mapping and sequence');
    if (list) {
      field = body.slice(1).trimStart();
      if (!/^[\w.-]+:(?:\s|$)/.test(field)) {
        scalar(field);
        level.child = !field;
        continue;
      }
      indent += body.indexOf(field);
      level.child = true;
      level = { indent, list: false, keys: new Set() };
      levels.push(level);
    }
    const entry = /^([\w.-]+):(?:[ \t]+(.*)|$)/.exec(field);
    if (!entry) throw new Error('expected a YAML key and value: ' + field);
    const [, key, raw = ''] = entry;
    if (level.keys.has(key)) throw new Error('duplicate YAML key: ' + key);
    level.keys.add(key);
    level.child = !raw || raw.startsWith('#');
    let value;
    if (/^[|>][-+]?(?:\s+#.*)?$/.test(raw)) {
      const block = [];
      let width;
      while (i + 1 < lines.length) {
        const line = lines[i + 1];
        const leading = /^ */.exec(line)[0].length;
        if (line.trim() && leading <= indent) break;
        if (line.trim()) {
          width ??= leading;
          if (leading < width) throw new Error('invalid YAML block scalar indentation');
        }
        block.push(line);
        i++;
      }
      // The split includes one synthetic empty line after the final newline.
      if (i === lines.length - 1) block.pop();
      const parts = block.map(line => line.slice(width));
      value = parts.join('\n');
      if (raw[0] === '>') {
        value = value.replace(/^(\S[^\n]*)\n(\n*)(?=\S)/gm, (_, line, blankLines) => line + (blankLines || ' '));
      }
      value += parts.length ? '\n' : '';
      if (raw[1] === '-') value = value.replace(/\n+$/, '');
      else if (raw[1] !== '+') value = value.replace(/\n+$/, '\n');
    } else {
      value = scalar(raw);
    }
    if (indent === 0) fields.set(key, value);
  }
  return fields;
}

function visibleMarkdown(source) {
  let fence = '';
  const lines = source.split('\n').map(line => {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      return '';
    }
    if (marker && !(marker[1][0] === '\x60' && marker[2].includes('\x60'))) {
      fence = marker[1];
      return '';
    }
    return line;
  });
  return lines.join('\n').replace(/(?<!\x60)(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)/g, 'code');
}

export function relativeLinks(source) {
  const markdown = visibleMarkdown(source);
  const links = [];
  // Both inline destinations (including images) and reference definitions.
  const start = /\]\(\s*|^ {0,3}\[(?:\\.|[^\]\n])+\]:[ \t]*(?:\n[ \t]*)?/gm;
  for (const match of markdown.matchAll(start)) {
    let i = match.index + match[0].length;
    let dest = '';
    if (markdown[i] === '<') {
      const angle = /^<((?:\\.|[^<>\n\\])*)>/.exec(markdown.slice(i));
      if (!angle) continue;
      dest = angle[1];
    } else {
      let depth = 0;
      for (; i < markdown.length && !/\s/.test(markdown[i]); i++) {
        const c = markdown[i];
        if (c === '\\' && i + 1 < markdown.length) dest += c + markdown[++i];
        else {
          if (c === ')' && depth === 0) break;
          if (c === '(') depth++;
          if (c === ')') depth--;
          dest += c;
        }
      }
    }
    const path = dest.split(/[?#]/, 1)[0];
    if (path && !/^(?:[a-z][\w+.-]*:|\/)/i.test(path)) {
      links.push(decodeURIComponent(path.replace(/\\([!-/:-@[-\x60{-~])/g, '$1')));
    }
  }
  return links;
}

export function checkContract(schema, validate = validateHandoff) {
  const done = { status: 'done', summary: '', root_cause: null, changed_files: [], guards_and_fallbacks: [],
    review_responses: [], verification: [], assumptions: [], design_concerns: [], unverified_gaps: [], questions: [], permission_request: null };
  const question = { question: 'Which?', facts_found: '', recommended_option: '', alternatives: [] };
  const permission = { action: 'publish', commands_or_paths: [], reason: '', reversible: false };
  const states = [done, { ...done, status: 'needs_input', questions: [question] },
    { ...done, status: 'needs_permission', permission_request: permission }];
  const sameKeys = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (!sameKeys(schema.required, Object.keys(done)) || !sameKeys(Object.keys(schema.properties), schema.required)) {
    throw new Error('handoff top-level required fields disagree');
  }
  if (!sameKeys(schema.properties.status.enum, states.map(s => s.status))) throw new Error('handoff status enum disagrees');
  for (const state of states) {
    if (!validate(state, schema).valid) throw new Error('validator rejects valid ' + state.status);
    for (const other of states) {
      if (other.status !== state.status && validate({ ...other, status: state.status }, schema).valid) {
        throw new Error('missing validator branch for ' + state.status);
      }
    }
  }
  for (const key of schema.required) {
    const incomplete = { ...done };
    delete incomplete[key];
    if (validate(incomplete, schema).valid) throw new Error('validator accepts missing ' + key);
  }
  if (validate({ ...done, status: 'unknown' }, schema).valid) throw new Error('validator accepts unknown status');
}

export function checkHost(home) {
  const config = join(home, '.gemini/config');
  const settings = join(config, 'config.json');
  const plugin = existsSync(settings) && JSON.parse(read(settings)).plugins?.['modern-web-guidance-plugin'];
  const skill = 'frontend-web-platform-guidance/SKILL.md';
  const conflict = Boolean(plugin) && plugin.enabled !== false && [join(config, 'skills', skill), join(home, '.agents/skills', skill)].some(existsSync);
  if (conflict) console.error('Conflict: modern-web-guidance-plugin and frontend-web-platform-guidance are both active');
  const check = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', join(root, 'scripts/install.ps1'), '-Check'], {
    stdio: 'inherit', env: { ...process.env, USERPROFILE: home }, windowsHide: true,
  });
  if (check.error) throw check.error;
  return !conflict && check.status === 0;
}

function main() {
  const { values } = parseArgs({ options: { 'extra-skill-dir': { type: 'string' }, 'check-host': { type: 'boolean' } } });
  const docs = [...repositoryFiles(root)].filter(path => /\.md$/i.test(path)).sort();
  let errors = 0;
  function inspect(label, action) {
    try { action(); }
    catch (err) {
      console.error(label + ': ' + err.message);
      errors++;
    }
  }
  function skill(file, label) {
    const fields = frontmatter(read(file));
    if (fields.get('name') !== basename(dirname(file))) throw new Error('name must match the directory');
    const description = fields.get('description');
    if (typeof description !== 'string' || !description.trim()) throw new Error('description must be a nonempty string');
    const limit = label === 'skills/frontend-web-platform-guidance/SKILL.md' ? 180 : 500;
    budget(label + ' description', Buffer.byteLength(description), limit);
  }
  function budget(label, bytes, limit) {
    console.log(label + ': ' + bytes + '/' + limit + ' B');
    if (bytes > limit) throw new Error('byte budget exceeded');
  }
  let linkCount = 0;
  let ruleBytes = 0;
  for (const file of docs) {
    const label = relative(root, file).split(sep).join('/');
    if (basename(file) === 'SKILL.md') inspect(label, () => skill(file, label));
    if (basename(file) === 'AGENTS.md') inspect(label, () => {
      const bytes = readFileSync(file).length;
      ruleBytes += bytes;
      budget(label, bytes, ruleLimits[label] ?? 1400);
    });
    inspect(label, () => {
      for (const path of relativeLinks(read(file))) {
        linkCount++;
        if (!existsSync(resolve(dirname(file), path))) {
          console.error(label + ': broken relative link: ' + path);
          errors++;
        }
      }
    });
  }
  inspect('resident rules', () => budget('resident rules total', ruleBytes, Object.values(ruleLimits).reduce((a, b) => a + b)));
  console.log(docs.length + ' Markdown files, ' + linkCount + ' relative links');
  if (values['extra-skill-dir']) {
    const dir = resolve(values['extra-skill-dir']);
    const single = join(dir, 'SKILL.md');
    const files = existsSync(single) ? [single] : readdirSync(dir).sort().map(name => join(dir, name, 'SKILL.md')).filter(existsSync);
    for (const file of files) inspect(file, () => skill(file, file));
  }
  const contract = 'skills/codex-loop/references/codex-handoff.schema.json';
  inspect(contract, () => {
    checkContract(JSON.parse(read(join(root, contract))));
    console.log('Handoff required fields and status enum: OK');
  });
  if (values['check-host'] && !checkHost(process.env.USERPROFILE ?? homedir())) errors++;
  console.log('Document checks: ' + errors + ' error(s)');
  process.exitCode = errors ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main();
