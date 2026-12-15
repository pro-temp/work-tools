export type Status = 'active' | 'completed';
export type SchemaVersion = 1 | 2 | 3;
export type DeletionFilter = 'exclude' | 'only' | 'include';
export type Validation = 'not_run' | 'passed' | 'failed';
export type ActivityKind = 'created' | 'edited' | 'completed' | 'reopened' | 'work_note' | 'done_noop' | 'reopen_noop' | 'deleted' | 'restored' | 'delete_noop' | 'restore_noop';
export interface Task {
  id: string;
  title: string;
  project: string | null;
  status: Status;
  created_at: string;
  updated_at: string;
  /** Current reads always include this; original receipts from older versions may omit it. */
  deleted_at?: string | null;
}
export interface Evidence {
  kind: 'artifact' | 'command' | 'commit' | 'deployment' | 'url' | 'other';
  value: string;
}
export type Completion = {
  outcome: string;
  evidence?: Evidence[];
} & (
  | { validation: 'not_run'; validation_note?: string | null }
  | { validation: 'passed' | 'failed'; validation_note: string }
);
export type WriteCommand = 'add' | 'edit' | 'done' | 'reopen' | 'note' | 'delete' | 'restore';
export type DesktopWriteCommand = Exclude<WriteCommand, 'delete' | 'restore'>;
export interface WriteInputs {
  add: { operation_id: string; title: string; project?: string | null };
  edit: { operation_id: string; task_id: string } & (
    | { title: string; project?: string | null }
    | { title?: string; project: string | null }
  );
  done: { operation_id: string; task_id: string } & Completion;
  reopen: { operation_id: string; task_id: string };
  note: { operation_id: string; task_id: string; text: string; evidence?: Evidence[] };
  delete: { operation_id: string; task_id: string; reason?: string | null };
  restore: { operation_id: string; task_id: string };
}
export type WriteInput = WriteInputs[WriteCommand];
export interface WriteResult {
  task: Task;
  activity: { seq: number; operation_id: string; kind: ActivityKind; occurred_at: string };
  changed: boolean;
}
export interface Activity {
  seq: number;
  operation_id: string;
  task_id: string;
  kind: ActivityKind;
  occurred_at: string;
  request_fingerprint: string;
  payload: Record<string, unknown>;
  result: WriteResult | ImportedActivityResult;
}
export interface ReportInput { from: string; to: string; timezone: string }
export interface ReportRange extends ReportInput { start_utc: string; end_utc: string }
export type ReportCompletion = Completion & {
  task_id: string; title: string; project: string | null; seq: number; occurred_at: string;
  deleted_at_end: string | null;
  imported?: true; import_id?: string; recorded_at?: string; source_task_id?: string;
  source_occurred_at?: string; history_complete?: false;
};
export interface Report {
  range: ReportRange;
  as_of: string;
  metadata_basis: string;
  completion_event_count: number;
  effective_outcome_count: number;
  reopened_event_count: number;
  completion_validation_counts: Record<Validation, number>;
  effective_validation_counts: Record<Validation, number>;
  completion_events: ReportCompletion[];
  effective_outcomes: ReportCompletion[];
  work_notes: Array<{task_id: string; title: string; project: string | null; seq: number; occurred_at: string; deleted_at_end: string | null; text: string; evidence: Evidence[]}>;
  history_complete?: false;
  history_notice?: string;
  source_imports?: SourceImportMetadata[];
}
export interface SourceImportMetadata {
  id: string; source: 'todoist'; imported_at: string; exported_at: string;
}
export interface ImportedActivityResult {
  imported: true; import_id: string; task_id: string; source_task_id: string; recorded_at: string;
}
export interface ImportTodoistInput { file: string }
export interface ImportTodoistResult {
  import_id: string; source: 'todoist'; source_sha256: string;
  imported_at: string; exported_at: string; history_complete: false; history_notice: string;
  backup: string | null; created_tasks: number; skipped_tasks: number; created_activity: number;
  source_counts: {
    tasks: number; activeTasks: number; completedTasks: number; comments: number;
    projects: number; projectComments: number; retainedActivityEvents: number;
  };
  mapping: Array<{source_id: string; task_id: string; parent_source_id: string | null; parent_task_id: string | null}>;
}
export interface WorklogExport {
  schema_version: SchemaVersion; tasks: Task[]; activity: Activity[];
  source_imports?: Array<SourceImportMetadata & {raw_json: string; result: ImportTodoistResult}>;
}
export type Response<T> = { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

export interface ProjectSummary { project: string | null; active: number; completed: number }
export interface SearchInput { query: string; status?: Status | 'all'; limit?: number }
export interface HostBoot {
  data_dir: string;
  schema_version: SchemaVersion;
  timezone: string;
  active: Task[];
  projects: ProjectSummary[];
}
export interface BackupResult { destination: string; schema_version: SchemaVersion }
export interface MigrationResult { migrated: boolean; from_version: SchemaVersion; schema_version: 3; backup: string | null }
export interface BackupEntry { name: string; created_at: string; bytes: number }
export interface BackupList { directory: string; items: BackupEntry[] }
export interface HostInputs extends Pick<WriteInputs, DesktopWriteCommand> {
  list: { status?: Status | 'all'; project?: string | null; deleted?: DeletionFilter };
  show: { task_id: string };
  report: ReportInput;
  report_markdown: ReportInput;
  projects: Record<string, never>;
  search: SearchInput;
  changes: Record<string, never>;
  backup: Record<string, never>;
  backups: Record<string, never>;
  delete_backup: { name: string };
}
export type HostMethod = keyof HostInputs;
export type HostRequest = { [K in HostMethod]: { id: number; method: K; params: HostInputs[K] } }[HostMethod];
export type HostResponse<T = unknown> = { id: number | null } & Response<T>;
export type HostEvent =
  | { event: 'ready'; node: string; boot: HostBoot }
  | { event: 'changed' }
  | { event: 'fatal'; error: { code: string; message: string } };
