import { randomUUID } from 'node:crypto';
import { fail } from './errors.mjs';
import { fingerprint, normalizeWrite, object, taskId, text } from './contract.mjs';
import { REPORT_KINDS, buildReport, normalizeRange } from './report.mjs';

/** @import {Task, WriteResult, WriteInputs} from './contracts.d.ts' */

export class Worklog {
  constructor(store, { clock = () => new Date() } = {}) {
    this.store = store;
    this.clock = clock;
  }

  /**
   * All mutations and original-response receipts commit together.
   * @template {keyof WriteInputs} K
   * @param {K} command
   * @param {WriteInputs[K]} input
   * @returns {WriteResult}
   */
  write(command, input) {
    const request = normalizeWrite(command, input);
    const requestFingerprint = fingerprint(request);
    return this.store.transaction(true, () => {
      const previous = this.store.receipt(request.operation_id);
      if (previous) {
        if (previous.request_fingerprint !== requestFingerprint) fail('OPERATION_CONFLICT', 'operation_id was already used for a different request.', 4);
        return JSON.parse(previous.result_json);
      }
      if (['delete', 'restore'].includes(command) && this.store.schemaVersion() < 3) {
        fail('MIGRATION_REQUIRED', 'Task deletion requires schema 3. Close old desktop hosts and run migrate with this data directory first.', 4);
      }
      const date = this.clock();
      if (!(date instanceof Date) || !Number.isFinite(date.getTime())) fail('INVALID_CLOCK', 'Clock did not return a valid Date.', 6);
      const now = date.toISOString();
      const latest = this.store.latestTime();
      if (latest && now < latest) fail('CLOCK_ROLLBACK', `System clock (${now}) is earlier than the latest recorded activity (${latest}). Correct the clock; writes resume once it passes that time.`, 4);
      let task = command === 'add' ? null : this.requireTask(request.task_id);
      if (task?.deleted_at && !['delete', 'restore'].includes(command)) fail('TASK_DELETED', `Task is deleted: ${task.id}. Restore it using the CLI before writing.`, 4);
      let kind, payload, changed = true;
      if (command === 'add') {
        task = { id: randomUUID(), title: request.title, project: request.project, status: 'active', created_at: now, updated_at: now, deleted_at: null };
        this.store.insertTask(task);
        kind = 'created';
        payload = { title: task.title, project: task.project };
      } else if (command === 'edit') {
        const changes = {};
        for (const field of ['title', 'project']) if (Object.hasOwn(request, field)) { changes[field] = request[field]; task[field] = request[field]; }
        kind = 'edited';
        payload = changes;
      } else if (command === 'done') {
        changed = task.status !== 'completed';
        kind = changed ? 'completed' : 'done_noop';
        payload = { outcome: request.outcome, validation: request.validation, validation_note: request.validation_note, evidence: request.evidence };
        task.status = 'completed';
      } else if (command === 'reopen') {
        changed = task.status !== 'active';
        kind = changed ? 'reopened' : 'reopen_noop';
        payload = {};
        task.status = 'active';
      } else if (command === 'delete') {
        changed = task.deleted_at === null;
        kind = changed ? 'deleted' : 'delete_noop';
        payload = { reason: request.reason };
        if (changed) task.deleted_at = now;
      } else if (command === 'restore') {
        changed = task.deleted_at !== null;
        kind = changed ? 'restored' : 'restore_noop';
        payload = {};
        task.deleted_at = null;
      } else {
        kind = 'work_note';
        payload = { text: request.text, evidence: request.evidence };
      }
      if (changed && command !== 'add') {
        task.updated_at = now;
        this.store.updateTask(task);
      }
      const activity = { operation_id: request.operation_id, task_id: task.id, kind, occurred_at: now, request_fingerprint: requestFingerprint, payload };
      const seq = this.store.append(activity);
      const result = { task, activity: { seq, operation_id: activity.operation_id, kind, occurred_at: now }, changed };
      this.store.saveReceipt(seq, result);
      return result;
    });
  }

  /** @param {string} id @returns {Task} */
  requireTask(id) {
    const task = this.store.task(id);
    if (!task) fail('TASK_NOT_FOUND', `Task not found: ${id}`, 3);
    return task;
  }

  list(input = {}) {
    object(input, ['status', 'project', 'deleted']);
    const status = input.status ?? 'active';
    if (!['active', 'completed', 'all'].includes(status)) fail('INVALID_INPUT', 'status must be active, completed, or all.');
    if (Object.hasOwn(input, 'project') && input.project !== null && (typeof input.project !== 'string' || !input.project.trim())) fail('INVALID_INPUT', 'project must be null or a nonempty string.');
    const deleted = input.deleted === undefined ? 'exclude' : input.deleted;
    if (!['exclude', 'only', 'include'].includes(deleted)) fail('INVALID_INPUT', 'deleted must be exclude, only, or include.');
    const filter = { status: status === 'all' ? undefined : status, deleted };
    if (Object.hasOwn(input, 'project')) filter.project = input.project === null ? null : input.project.trim();
    return this.store.transaction(false, () => this.store.tasks(filter));
  }

  show(input) {
    object(input, ['task_id']);
    const id = taskId(input.task_id);
    const { task, rows } = this.store.transaction(false, () => ({ task: this.requireTask(id), rows: this.store.activity({ taskId: id }) }));
    return { task, activity: rows.map(row => this.store.decodeActivity(row)) };
  }

  projects(input = {}) {
    object(input, []);
    return this.store.transaction(false, () => this.store.projectCounts());
  }

  search(input) {
    object(input, ['query', 'status', 'limit']);
    const query = text(input.query, 'query', { max: 200 });
    const status = input.status === undefined ? 'all' : input.status;
    const limit = input.limit === undefined ? 50 : input.limit;
    if (!['active', 'completed', 'all'].includes(status)) fail('INVALID_INPUT', 'status must be active, completed, or all.');
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail('INVALID_INPUT', 'limit must be an integer from 1 to 200.');
    const pattern = `%${query.replace(/[\\%_]/g, value => `\\${value}`)}%`;
    return this.store.transaction(false, () => this.store.searchTasks(pattern, status === 'all' ? undefined : status, limit));
  }

  report(input) {
    const range = normalizeRange(input);
    const { rows, imports } = this.store.transaction(false, () => ({
      rows: this.store.activityBetween(range.start_utc, range.end_utc, REPORT_KINDS),
      imports: this.store.importHistory(),
    }));
    return buildReport(range, rows, imports);
  }

  export(input = {}) {
    object(input, []);
    const { version, tasks, rows, archives } = this.store.transaction(false, () => ({
      version: this.store.schemaVersion(), tasks: this.store.tasks({ deleted: 'include' }), rows: this.store.activity(), archives: this.store.importArchives(),
    }));
    const result = { schema_version: version, tasks, activity: rows.map(row => this.store.decodeActivity(row)) };
    if (archives.length) result.source_imports = archives.map(({ raw_json, result_json, ...row }) => ({
      ...row, raw_json, result: JSON.parse(result_json),
    }));
    return result;
  }
}
