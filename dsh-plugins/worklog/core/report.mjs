import { object, text } from './contract.mjs';
import { fail } from './errors.mjs';

function dateValue(value, name) {
  const date = text(value, name, { max: 10 });
  const milliseconds = Date.parse(`${date}T00:00:00.000Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(milliseconds) || new Date(milliseconds).toISOString().slice(0, 10) !== date) {
    fail('INVALID_INPUT', `${name} must be a valid YYYY-MM-DD date.`);
  }
  return milliseconds;
}

function midnight(date, timezone) {
  const desired = dateValue(date, 'date');
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  } catch { fail('INVALID_INPUT', `Invalid timezone: ${timezone}`); }
  function localAsUTC(timestamp) {
    const parts = Object.fromEntries(formatter.formatToParts(timestamp).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    return Date.parse(`${parts.year.padStart(4, '0')}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.000Z`);
  }
  // Probe both sides of offset changes; resolve an ambiguous midnight to its first occurrence.
  const candidates = new Set();
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const probe = desired + hours * 3600000;
    const offset = localAsUTC(probe) - probe;
    const candidate = desired - offset;
    if (localAsUTC(candidate) === desired) candidates.add(candidate);
  }
  if (!candidates.size) fail('INVALID_DATE_BOUNDARY', `Local midnight does not exist for ${date} in ${timezone}; use a different date boundary.`);
  return new Date(Math.min(...candidates)).toISOString();
}

export function normalizeRange(input) {
  object(input, ['from', 'to', 'timezone']);
  const startDate = dateValue(input.from, 'from');
  const endDate = dateValue(input.to, 'to');
  if (startDate >= endDate) fail('INVALID_INPUT', 'to is exclusive and must be later than from.');
  const timezone = text(input.timezone, 'timezone', { max: 100 });
  if (/^[+-]/.test(timezone)) fail('INVALID_INPUT', 'timezone must be an IANA name, for example UTC or Asia/Shanghai.');
  return { from: input.from, to: input.to, timezone, start_utc: midnight(input.from, timezone), end_utc: midnight(input.to, timezone) };
}

/** The only activity kinds a report reads; no-op receipts are never outcomes or transitions. */
export const REPORT_KINDS = ['completed', 'reopened', 'work_note', 'deleted', 'restored'];

/**
 * rows: REPORT_KINDS events in [start_utc, end_utc) ordered by occurred_at, seq.
 * A completion/note implies the task was visible then. All later status/deletion
 * changes before end_utc are also in the period; current deletion is never used.
 */
export function buildReport(range, rows, imports = []) {
  const status = new Map();
  const deleted = new Map();
  const completions = [], notes = [];
  let reopened = 0;
  for (const row of rows) {
    if (row.kind === 'deleted') { deleted.set(row.task_id, row.occurred_at); continue; }
    if (row.kind === 'restored') { deleted.set(row.task_id, null); continue; }
    if (row.kind === 'reopened') { status.set(row.task_id, 'active'); reopened++; continue; }
    const entry = { task_id: row.task_id, title: row.title, project: row.project, seq: row.seq, occurred_at: row.occurred_at, ...JSON.parse(row.payload_json) };
    if (row.kind === 'completed') { status.set(row.task_id, 'completed'); completions.push(entry); }
    else if (row.kind === 'work_note') notes.push(entry);
  }
  for (const entry of [...completions, ...notes]) entry.deleted_at_end = deleted.get(entry.task_id) ?? null;
  const latestCompletion = new Map();
  for (const entry of completions) latestCompletion.set(entry.task_id, entry);
  const effective = [...latestCompletion.values()].filter(entry => status.get(entry.task_id) === 'completed' && entry.deleted_at_end === null).sort((a, b) => a.seq - b.seq);
  const counts = entries => {
    const result = { not_run: 0, passed: 0, failed: 0 };
    for (const entry of entries) result[entry.validation]++;
    return result;
  };
  const report = {
    range, as_of: 'immediately before end_utc',
    metadata_basis: 'Titles and projects are current values from the report snapshot, not historical values.',
    completion_event_count: completions.length,
    effective_outcome_count: effective.length,
    reopened_event_count: reopened,
    completion_validation_counts: counts(completions),
    effective_validation_counts: counts(effective),
    completion_events: completions,
    effective_outcomes: effective,
    work_notes: notes,
  };
  if (imports.length) {
    report.history_complete = false;
    report.source_imports = imports;
    report.history_notice = 'Todoist history is incomplete. Imported completion events are only the verified last completions in the source snapshot; retained activity is archived, not reconstructed. Effective outcomes reflect known records, not a guaranteed complete historical state.';
  }
  return report;
}

function plain(value) { return String(value).replace(/[\\`*_[\]<>#!|]/g, '\\$&').replace(/\r?\n/g, ' '); }

export function markdownReport(report) {
  const lines = [
    '# Worklog 报告', '',
    `日期：${report.range.from} ≤ 当地日期 < ${report.range.to}（${report.range.timezone}）`,
    `UTC：${report.range.start_utc} ≤ 事件时间 < ${report.range.end_utc}`, '',
    `完成事件：${report.completion_event_count}；截止时有效成果：${report.effective_outcome_count}；重新打开事件：${report.reopened_event_count}。`,
    '标题和项目使用报告快照中的当前值；成果及删除状态截至区间末尾，不包含末尾时刻。有效成果排除截止时已删除的任务；历史事件仍保留。', '',
    '## 有效成果', '',
  ];
  if (report.history_notice) lines.splice(2, 0, `> ${report.history_notice}`, '');
  for (const item of report.effective_outcomes) {
    lines.push(`- ${item.imported ? '[imported] ' : ''}${plain(item.title)}（${item.task_id}）${item.project ? ` / ${plain(item.project)}` : ''}: ${plain(item.outcome)}`,
      `  验证：${item.validation}${item.validation_note ? ` — ${plain(item.validation_note)}` : ''}`);
    for (const evidence of item.evidence) lines.push(`  证据 [${evidence.kind}]：${plain(evidence.value)}`);
  }
  if (!report.effective_outcomes.length) lines.push('无。');
  lines.push('', '## 本期完成事件', '');
  for (const item of report.completion_events) lines.push(`- ${item.occurred_at} #${item.seq} ${plain(item.title)}${item.deleted_at_end ? ' [截止时已删除]' : ''}：${plain(item.outcome)}；验证 ${item.validation}`);
  if (!report.completion_events.length) lines.push('无。');
  lines.push('', '## 验证统计', '',
    '| 状态 | 完成事件 | 有效成果 |', '| --- | ---: | ---: |');
  for (const state of ['not_run', 'passed', 'failed']) lines.push(`| ${state} | ${report.completion_validation_counts[state]} | ${report.effective_validation_counts[state]} |`);
  lines.push('', '## 工作记录', '');
  for (const note of report.work_notes) {
    lines.push(`- ${note.occurred_at} ${plain(note.title)}${note.deleted_at_end ? ' [截止时已删除]' : ''}：${plain(note.text)}`);
    for (const evidence of note.evidence) lines.push(`  证据 [${evidence.kind}]：${plain(evidence.value)}`);
  }
  if (!report.work_notes.length) lines.push('无。');
  return `${lines.join('\n')}\n`;
}
