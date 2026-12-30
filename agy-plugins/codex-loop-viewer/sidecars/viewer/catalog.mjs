import { createHash } from 'node:crypto';
import { setImmediate as yieldToRequests } from 'node:timers/promises';
import { scanRuns } from './parser.mjs';

const HISTORY_MS = 45_000;

function listRow({ id, scope, effectiveState, subtaskId, title, taskKind, updatedAt, gate }) {
  return {
    id, scope, effectiveState, subtaskId, title, taskKind, updatedAt,
    gate: gate && { final_status: gate.final_status, review_in_progress: gate.review_in_progress },
  };
}

// Each pane has its own selection, ordering and registry. Publish a complete
// snapshot only after the scan so parallel detail/Raw requests keep working.
export class RunCatalog {
  constructor(appDataDir, conversationId, workspaces) {
    this.appDataDir = appDataDir;
    this.conversationId = conversationId;
    this.workspaces = workspaces;
    this.snapshot = null;
    this.historyDue = 0;
    this.entries = new Map();
    this.pending = null;
  }

  async scan(full, selectedRunId) {
    const scanner = scanRuns(this.appDataDir, this.conversationId, this.workspaces,
      full ? null : this.snapshot, selectedRunId);
    let slice = performance.now();
    let step = scanner.next();
    while (!step.done) {
      if (performance.now() - slice >= 16) {
        await yieldToRequests();
        slice = performance.now();
      }
      step = scanner.next();
    }

    const snapshot = step.value;
    const { runs, defaultRunId } = snapshot.result;
    const rows = runs.map(listRow);
    const etag = createHash('sha1').update(JSON.stringify(rows)).digest('hex').slice(0, 16);
    this.entries = new Map(runs.map((run) => [run.id, run]));
    this.snapshot = snapshot;
    this.payload = { runs: rows, defaultRunId, etag };
    if (full) this.historyDue = Date.now() + HISTORY_MS;
  }

  async refresh(force, selectedRunId) {
    if (this.pending) {
      await this.pending;
      if (!force) return;
    }
    const full = force || !this.snapshot || Date.now() >= this.historyDue;
    this.pending = this.scan(full, selectedRunId);
    try {
      await this.pending;
    } finally {
      this.pending = null;
    }
  }

  async list({ etag, selectedRunId = '', force = false }) {
    await this.refresh(force, selectedRunId);
    // Existing panes can stay open while just the sidecar reloads.
    if (etag === undefined) return this.snapshot.result;
    return etag === this.payload.etag ? { unchanged: true, etag } : this.payload;
  }

  async getRun(id) {
    if (!this.entries.has(id)) await this.refresh(true, id);
    return this.entries.get(id);
  }

  async hasSession(sessionId) {
    const known = () => this.snapshot && this.snapshot.result.runs.some(
      (run) => run.confirmedSessions.some((s) => s.sessionId === sessionId));
    if (!known()) await this.refresh(true, '');
    return known();
  }
}
