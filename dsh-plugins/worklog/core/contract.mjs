import { createHash } from 'node:crypto';
import { fail } from './errors.mjs';

export function object(value, allowed, name = 'input') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('INVALID_INPUT', `${name} must be an object.`);
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  if (unknown.length) fail('INVALID_INPUT', `Unknown ${name} field(s): ${unknown.join(', ')}.`);
  return value;
}

export function text(value, name, { optional = false, max = 10000 } = {}) {
  if ((value === undefined || value === null) && optional) return null;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  // Limits count Unicode code points; UTF-16 length is an upper bound, so short strings skip the count.
  if (!trimmed || (trimmed.length > max && [...trimmed].length > max)) {
    fail('INVALID_INPUT', `${name} must be a nonempty string of at most ${max} characters.`);
  }
  return trimmed;
}

export function taskId(value) {
  const id = text(value, 'task_id', { max: 36 }).toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[45][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) {
    fail('INVALID_INPUT', 'task_id must be the complete UUID returned by add or import-todoist.');
  }
  return id;
}

export function evidence(value = []) {
  if (!Array.isArray(value) || value.length > 100) fail('INVALID_INPUT', 'evidence must be an array of at most 100 entries.');
  return value.map(item => {
    object(item, ['kind', 'value'], 'evidence');
    if (!['artifact', 'command', 'commit', 'deployment', 'url', 'other'].includes(item.kind)) {
      fail('INVALID_INPUT', 'Unknown evidence kind.');
    }
    return { kind: item.kind, value: text(item.value, 'evidence.value') };
  });
}

export function normalizeWrite(command, input) {
  const fields = {
    add: ['title', 'project'],
    edit: ['task_id', 'title', 'project'],
    done: ['task_id', 'outcome', 'validation', 'validation_note', 'evidence'],
    reopen: ['task_id'],
    note: ['task_id', 'text', 'evidence'],
    delete: ['task_id', 'reason'],
    restore: ['task_id'],
  };
  if (!fields[command]) fail('INVALID_INPUT', `Unknown write command: ${command}`);
  object(input, ['operation_id', ...fields[command]]);
  const request = { command, operation_id: text(input.operation_id, 'operation_id', { max: 200 }) };
  if (command !== 'add') request.task_id = taskId(input.task_id);
  if (command === 'add' || (command === 'edit' && Object.hasOwn(input, 'title'))) {
    request.title = text(input.title, 'title', { max: 1000 });
  }
  if (command === 'add' || (command === 'edit' && Object.hasOwn(input, 'project'))) {
    request.project = text(input.project, 'project', { optional: true, max: 1000 });
  }
  if (command === 'edit' && !Object.hasOwn(request, 'title') && !Object.hasOwn(request, 'project')) {
    fail('INVALID_INPUT', 'edit requires title and/or project.');
  }
  if (command === 'done') {
    request.outcome = text(input.outcome, 'outcome');
    if (!['not_run', 'passed', 'failed'].includes(input.validation)) fail('INVALID_INPUT', 'validation must be not_run, passed, or failed.');
    request.validation = input.validation;
    request.validation_note = text(input.validation_note, 'validation_note', { optional: input.validation === 'not_run' });
    request.evidence = evidence(input.evidence);
  }
  if (command === 'note') {
    request.text = text(input.text, 'text');
    request.evidence = evidence(input.evidence);
  }
  if (command === 'delete') request.reason = text(input.reason, 'reason', { optional: true });
  return request;
}

export function fingerprint(value) {
  function canonical(item) {
    if (Array.isArray(item)) return item.map(canonical);
    if (item && typeof item === 'object') return Object.fromEntries(Object.keys(item).sort().map(key => [key, canonical(item[key])]));
    return item;
  }
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}
