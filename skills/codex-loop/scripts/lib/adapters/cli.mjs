import { join } from 'node:path';
import { nonblank } from '../review-io.mjs';
import { parseText, patchDoctor, resolveExecutable, writeTempFiles } from './shared.mjs';

const bindings = ['model', 'effort'];

export default {
  allowedFields: ['command', 'args_template', 'prompt_delivery', 'model_args', 'effort_args'],
  validate(r, id, { check }) {
    if ('command' in r) check(nonblank(r.command), `${id}: invalid command`);
    if ('args_template' in r) check(Array.isArray(r.args_template) && r.args_template.every((a) => typeof a === 'string'), `${id}: invalid args_template`);
    if ('prompt_delivery' in r) check(['stdin', 'arg_file', 'arg_inline'].includes(r.prompt_delivery), `${id}: unknown prompt_delivery`);
    for (const key of bindings) {
      const field = key + '_args';
      if (field in r) check(Array.isArray(r[field]) && r[field].every(nonblank)
        && r[field].some(arg => arg.includes(`{${key}}`)), `${id}: ${field} requires nonblank arguments including {${key}}`);
    }
    if (r.enabled && r.adapter === 'cli') {
      check(nonblank(r.command), `${id}: cli requires command`);
      const placeholder = { arg_file: '{prompt_file}', arg_inline: '{prompt}' }[r.prompt_delivery];
      if (placeholder) check(r.args_template?.some(arg => arg.includes(placeholder)), `${id}: args_template needs ${placeholder}`);
    }
  },
  resolveMetadata(r) {
    return { model: r.model?.trim() ?? null, effort: r.effort?.trim() ?? null };
  },
  doctor(r, { configDir }) {
    const command = resolveExecutable(r.command, configDir);
    return patchDoctor(r, configDir, command, command !== null);
  },
  prepare(r, { configDir, id, input, model, effort, workDir, runDir, diffFile, prompt, env }) {
    const extra = [];
    const values = { model, effort };
    for (const key of bindings) {
      const field = key + '_args';
      if (nonblank(input[key]) && !r[field]) throw new Error(`${id}: configure ${field} to override ${key}`);
      if (values[key] && r[field]) {
        for (const arg of r[field]) extra.push(arg.replaceAll(`{${key}}`, () => values[key]));
      }
    }
    const command = resolveExecutable(r.command, configDir);
    if (!command) throw new Error('Executable not found for ' + id);
    const placeholders = { workdir: workDir, diff_file: diffFile, prompt };
    let tempDir;
    if (r.prompt_delivery === 'arg_file') {
      tempDir = writeTempFiles(join(runDir, '.review-prompt-'), [['prompt.txt', prompt]]);
      placeholders.prompt_file = join(tempDir, 'prompt.txt');
    }
    const template = r.args_template ?? [];
    const expanded = template.map(arg => arg.replace(/\{(workdir|diff_file|prompt_file|prompt)\}/g, (token, name) => placeholders[name] ?? token));
    const separator = template.indexOf('--');
    const args = separator === -1 ? expanded.concat(extra) : expanded.slice(0, separator).concat(extra, expanded.slice(separator));
    return { command, args, env, tempDir, stdin: ['arg_file', 'arg_inline'].includes(r.prompt_delivery) ? '' : prompt };
  },
  parseOutput: parseText,
};
