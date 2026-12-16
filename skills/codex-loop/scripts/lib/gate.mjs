import { rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { getAdapter } from './adapters/index.mjs';
import { configPath, defaultGate, defaultJevModel, inRange, jevKeySource, readConfig, selectedReviewer } from './config.mjs';
import { isMainModule, writeFileAtomic } from './slots.mjs';
import { jsonCli, nonblank, readOptional, withFileLock, writeJson } from './review-io.mjs';
import { captureBaseline, computeSnapshot, readVerifiedPatch, sha256, workspaceChange } from './review-snapshot.mjs';
import { assessJev, isCount, isProbability } from './typesafe-jev.mjs';
import { inconclusive, normalizeReceipt } from './review-receipt.mjs';

const ledger = (runDir) => join(runDir, 'gate-state.json');
export const withGate = (runDir, fn) => withFileLock(ledger(runDir), fn);

export function readGate(runDir) {
  const bytes = readOptional(ledger(runDir));
  if (bytes === null) return null;
  const state = JSON.parse(bytes);
  if (state.schema_version !== 1 || typeof state.gate_locked !== 'boolean' || !Array.isArray(state.third_party_reviews)) {
    throw new Error('Invalid gate-state.json');
  }
  return state;
}

export function saveGate(runDir, state) {
  state.updated_at = new Date().toISOString();
  writeJson(ledger(runDir), state);
}

function checkConfig(runDir, state, batchId = null) {
  const config = readConfig();
  const ctx = { configDir: dirname(configPath()) };
  if (state?.gate_locked) {
    const pinned = state.config_snapshot.reviewer;
    const current = config.third_party_reviewers.reviewers[pinned.id];
    if (current?.adapter === pinned.adapter) {
      const { model, effort, refreshWhenLocked } = getAdapter(current.adapter).resolveMetadata(current, ctx);
      if (refreshWhenLocked && (pinned.model !== model || pinned.effort !== effort)) {
        Object.assign(pinned, { model, effort });
        saveGate(runDir, state);
      }
    }
    return { should_skip: false, reason: 'gate_locked', config_snapshot: state.config_snapshot };
  }
  const id = selectedReviewer(config);
  const skip = !config.risk_gate.enabled || id === null;
  const reviewer = config.third_party_reviewers.reviewers[id];
  const metadata = id === null ? null : getAdapter(reviewer.adapter).resolveMetadata(reviewer, ctx);
  const gate = config.risk_gate;
  const risk_gate = Object.fromEntries(Object.keys(defaultGate).map(key => [key, gate[key]]));
  if (gate.score_exclude_globs?.length) risk_gate.score_exclude_globs = [...new Set(gate.score_exclude_globs)].sort();
  for (const key of ['assessor_provider', 'jev_model', 'jev_long_context']) {
    if (key in gate) risk_gate[key] = gate[key];
  }
  if (gate.assessor_provider === 'typesafe') {
    risk_gate.jev_model ??= defaultJevModel;
    risk_gate.jev_long_context ??= false;
  }
  const config_snapshot = {
    risk_gate,
    reviewer: id === null ? null : {
      id,
      display_name: reviewer.display_name,
      adapter: reviewer.adapter,
      model: metadata.model,
      effort: metadata.effort,
    },
  };
  if (runDir) {
    const next = state || { schema_version: 1, batch_id: batchId, snapshot_id: null, volume_metrics: null, assessment: null,
      gate_locked: false, third_party_reviews: [], final_status: 'pending_score', final_reason: '' };
    if (JSON.stringify(next.config_snapshot?.risk_gate.score_exclude_globs) !== JSON.stringify(risk_gate.score_exclude_globs)) {
      if (next.volume_metrics?.multi_worktree) next.multi_worktree = true;
      next.snapshot_id = null;
      next.volume_metrics = null;
      delete next.score_context_id;
      delete next.score_diff_sha256;
    }
    if (skip || JSON.stringify(next.config_snapshot) !== JSON.stringify(config_snapshot)) {
      next.final_status = skip ? 'skipped_unconfigured' : 'pending_score';
      next.final_reason = skip ? (!config.risk_gate.enabled ? 'risk_gate disabled' : 'No enabled reviewer') : 'Awaiting risk assessment';
      next.assessment = null;
    }
    next.config_snapshot = config_snapshot;
    saveGate(runDir, next);
  }
  return { should_skip: skip, reason: skip ? 'skipped_unconfigured' : 'configured', config_snapshot };
}

function scoringFiles(state, runDir) {
  const excluded = state.volume_metrics.excluded_from_scoring;
  return state.score_context_id && excluded.files > 0
    ? { diffFile: resolve(runDir, 'score-diff.patch'), statFile: resolve(runDir, 'score-diff-stat.txt'), excluded }
    : { diffFile: resolve(runDir, 'final-diff.patch'), statFile: resolve(runDir, 'diff-stat.txt') };
}

function scoreContext(state, runDir) {
  if (!state.score_context_id) return {};
  return { score_context_id: state.score_context_id, excluded_from_scoring: state.volume_metrics.excluded_from_scoring,
    score_diff_file: scoringFiles(state, runDir).diffFile };
}

function snapshot(state, { workDir, runDir, multiWorktree }) {
  const globs = state.config_snapshot.risk_gate.score_exclude_globs;
  const joint = multiWorktree || state.volume_metrics?.multi_worktree || state.multi_worktree;
  const result = computeSnapshot(workDir, runDir, joint, state.baseline_head, globs);
  const { snapshot_id, volume_metrics } = result;
  delete state.multi_worktree; // A rule refresh preserves this flag only until metrics have been rebuilt.
  const warnings = volume_metrics.attribution_warnings.map(warning => '\n' + warning).join('');
  writeFileAtomic(join(runDir, 'final-diff.patch'), result.patch);
  writeFileAtomic(join(runDir, 'diff-stat.txt'), result.stat + warnings);
  const previousContext = state.score_context_id;
  const scoreFile = join(runDir, 'score-diff.patch');
  const statFile = join(runDir, 'score-diff-stat.txt');
  if (result.scorePatch) {
    writeFileAtomic(scoreFile, result.scorePatch);
    writeFileAtomic(statFile, Buffer.concat([result.scoreStat, Buffer.from(warnings)]));
  } else {
    rmSync(scoreFile, { force: true });
    rmSync(statFile, { force: true });
  }
  if (globs) {
    state.score_diff_sha256 = result.scorePatch ? sha256(result.scorePatch) : snapshot_id;
    state.score_context_id = sha256(JSON.stringify([snapshot_id, globs, volume_metrics.multi_worktree, state.score_diff_sha256]));
  }
  if (snapshot_id !== state.snapshot_id || volume_metrics.volume !== state.volume_metrics?.volume || state.score_context_id !== previousContext) {
    state.final_status = state.gate_locked ? 'pending_review' : 'pending_score';
    state.final_reason = 'New snapshot requires assessment or review';
    state.assessment = null;
  }
  Object.assign(state, { snapshot_id, volume_metrics, baseline_head: result.baseline_head });
  saveGate(runDir, state);
  return { snapshot_id, volume_metrics, attribution_warnings: volume_metrics.attribution_warnings, ...scoreContext(state, runDir) };
}

function assessorMetadata(a) {
  if (!['subagent', 'typesafe', 'rule'].includes(a?.provider)) throw new Error('Invalid assessor.provider');
  const meta = { provider: a.provider };
  for (const key of ['model', 'response_model', 'fallback_reason']) {
    if (!(key in a)) continue;
    if (a[key] !== null && !nonblank(a[key])) throw new Error('Invalid assessor.' + key);
    meta[key] = a[key];
  }
  if ('latency_ms' in a) {
    if (!isCount(a.latency_ms)) throw new Error('Invalid assessor.latency_ms');
    meta.latency_ms = a.latency_ms;
  }
  for (const [field, keys, valid] of [
    ['usage', ['input_tokens', 'output_tokens'], isCount],
    ['raw_confidence', ['scope', 'risk', 'needs_caller_context'], isProbability],
  ]) {
    if (!(field in a)) continue;
    if (!a[field] || typeof a[field] !== 'object' || Array.isArray(a[field])) throw new Error('Invalid assessor.' + field);
    meta[field] = {};
    for (const key of keys) {
      if (!(key in a[field])) continue;
      if (!valid(a[field][key])) throw new Error('Invalid assessor.' + field + '.' + key);
      meta[field][key] = a[field][key];
    }
  }
  return meta;
}

function score(state, input, options = {}) {
  const a = input.assessment;
  const providedIds = [input.snapshotId, a?.snapshot_id].filter((v) => v !== undefined && v !== null && v !== '');
  if (!state.snapshot_id || !providedIds.length || providedIds.some((id) => id !== state.snapshot_id)) {
    throw new Error('Missing or stale snapshot for score');
  }
  if (state.final_status === 'closed_by_user' || state.final_status === 'passed') {
    throw new Error(`Snapshot is already finalized (${state.final_status}); take a new snapshot if code changed`);
  }
  if (!a || !inRange(a.scope, 3) || !inRange(a.risk, 4) || !['high', 'medium', 'low'].includes(a.confidence)
    || typeof a.inconclusive !== 'boolean' || !nonblank(a.rationale) || !Array.isArray(a.watch_points)
    || !a.watch_points.every(nonblank) || ('high_risk_path_evidence' in a && typeof a.high_risk_path_evidence !== 'string')) {
    throw new Error('Invalid assessment (scope, risk, confidence, inconclusive, rationale, watch_points, high_risk_path_evidence)');
  }
  const { threshold, high_risk_floor } = state.config_snapshot.risk_gate;
  const volume = state.volume_metrics.volume;
  const total_score = volume + a.scope + a.risk;
  const atFloor = a.risk >= high_risk_floor;
  const borderline = Math.abs(Math.max(total_score - threshold, a.risk - high_risk_floor)) <= 1;
  let decision;
  if (a.inconclusive) decision = 'needs_user';
  else if (state.gate_locked) decision = 'trigger';
  else if (a.confidence === 'low' && borderline && options.jevPolicy !== true) decision = 'needs_user';
  else if (total_score >= threshold || (options.rulePolicy && high_risk_floor === 0)) decision = 'trigger';
  else if (atFloor) decision = nonblank(a.high_risk_path_evidence) ? 'trigger' : 'needs_user';
  else decision = 'skip_low';
  state.assessment = { snapshot_id: state.snapshot_id, volume, scope: a.scope, risk: a.risk, confidence: a.confidence,
    inconclusive: a.inconclusive, rationale: a.rationale, watch_points: a.watch_points,
    high_risk_path_evidence: a.high_risk_path_evidence ?? '', total_score, decision };
  if ('assessor' in a) state.assessment.assessor = assessorMetadata(a.assessor);
  if (decision === 'trigger') state.gate_locked = true;
  state.final_status = { trigger: 'pending_review', skip_low: 'skipped_low', needs_user: 'needs_user' }[decision];
  state.final_reason = a.rationale;
  saveGate(input.runDir, state);
  return state.assessment;
}

function requireScorableGate(state) {
  if (!state.config_snapshot.reviewer || !state.config_snapshot.risk_gate.enabled) throw new Error('Risk gate is unconfigured or disabled');
  if (state.pending_external) throw new Error('Record the outstanding MCP review before taking a new snapshot or score');
}

function subagentFallback(snapshot_id, fallback_reason) {
  return { ok: true, assessed: false, next_action: 'run_subagent', snapshot_id, fallback_reason };
}

function patchStat(patch) {
  return patch.toString().split(/(?=^diff --git )/m).filter((s) => s.startsWith('diff --git ')).map((section) => {
    const header = section.slice('diff --git '.length, section.indexOf('\n'));
    const path = header.replace(/^("?)a\/(.+)\1 \1b\/\2\1$/, '$1$2$1');
    if (section.includes('\nGIT binary patch\n')) return `${path} | Bin`;
    let added = 0;
    let deleted = 0;
    for (const line of section.split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++ ')) added++;
      else if (line.startsWith('-') && !line.startsWith('--- ')) deleted++;
    }
    return `${path} | +${added} -${deleted}`;
  }).join('\n');
}

export function verifiedScoringPatch(state, runDir, full = readVerifiedPatch(runDir, state.snapshot_id)) {
  const files = scoringFiles(state, runDir);
  if (!files.excluded) return { ...files, patch: full };
  const patch = readOptional(files.diffFile);
  if (patch === null || sha256(patch) !== state.score_diff_sha256) throw new Error('Stale or missing score-diff.patch; take a new snapshot');
  return { ...files, patch };
}

function recordScore(state, input) {
  const ids = [input.scoreContextId, input.assessment?.score_context_id].filter(id => id != null && id !== '');
  if ((state.score_context_id && !ids.length) || ids.some(id => id !== state.score_context_id)) {
    throw new Error('Missing or stale score_context_id; assess the current snapshot');
  }
  if (state.score_context_id) verifiedScoringPatch(state, input.runDir);
  return score(state, input);
}

function finishAssessment(state, input, batchId, options) {
  if (batchId) state.batch_id = batchId;
  const assessment = score(state, input, options);
  return { ok: true, assessed: true, next_action: assessment.decision === 'trigger' ? 'run_review' : 'finalize', assessment };
}

function prepareAssessment(state, input, batchId) {
  const { runDir, snapshotId, task } = input;
  requireScorableGate(state);
  if (!snapshotId || snapshotId !== state.snapshot_id) throw new Error('Missing or stale snapshot for assess');
  if (['closed_by_user', 'passed'].includes(state.final_status)) throw new Error('Snapshot is already finalized: ' + state.final_status);
  const { patch } = verifiedScoringPatch(state, runDir);
  if (state.gate_locked) {
    return { ok: true, assessed: false, next_action: 'already_locked', snapshot_id: snapshotId, reason: 'gate_locked' };
  }
  const config = readConfig();
  if (!config.risk_gate.enabled || selectedReviewer(config) === null) throw new Error('Risk gate is unconfigured or disabled');
  const metrics = state.volume_metrics;
  if (metrics.attribution_warnings.length) return subagentFallback(snapshotId, 'attribution_warnings');
  if (metrics.raw?.files > 0 && metrics.excluded_from_scoring.files === metrics.raw.files && metrics.files === 0 && !metrics.multi_worktree) {
    const assessment = { scope: 0, risk: 0, confidence: 'high', inconclusive: false,
      rationale: '所有变更均命中评分与正式独审的排除规则。', watch_points: ['终检仍校验完整快照'],
      assessor: { provider: 'rule', model: null, latency_ms: 0, fallback_reason: null } };
    return finishAssessment(state, { ...input, assessment }, batchId, { rulePolicy: true });
  }
  const pinned = state.config_snapshot.risk_gate;
  if (pinned.assessor_provider !== 'typesafe' || config.risk_gate.assessor_provider !== 'typesafe') return subagentFallback(snapshotId, 'provider_not_enabled');
  const source = jevKeySource(config.risk_gate);
  if (!source) return subagentFallback(snapshotId, 'missing_api_key');
  if (!nonblank(task)) throw new Error('Task must include the goal and acceptance criteria');
  const apiKey = source === 'config' ? config.risk_gate.jev_api_key : process.env.TYPESAFE_API_KEY;
  return { state, gate: { ...config.risk_gate, ...pinned }, apiKey, task, patch, stat: patchStat(patch), batchId };
}

async function commitAssessment(input, prepared) {
  const { runDir, snapshotId } = input;
  const result = await assessJev(prepared);
  if (result.fallback_reason) return subagentFallback(snapshotId, result.fallback_reason);
  return withGate(runDir, () => {
    const current = readGate(runDir);
    // Compare the complete ledger, including batch, snapshot, volume, settings, status and timestamp.
    if (JSON.stringify(current) !== JSON.stringify(prepared.state)) throw new Error('Gate changed during assess; the Jev score was discarded');
    verifiedScoringPatch(current, runDir);
    return finishAssessment(current, { ...input, assessment: result.assessment }, prepared.batchId, { jevPolicy: true });
  });
}

export function nextRound(state, snapshotId) {
  if (!state?.gate_locked || !state.snapshot_id || state.snapshot_id !== snapshotId) throw new Error('Review requires a locked gate and the reviewed snapshot_id');
  if (state.final_status === 'closed_by_user') throw new Error('This snapshot was closed by the user');
  if (state.final_status === 'needs_user') throw new Error('Resolve the inconclusive assessment before review');
  if (state.third_party_reviews.length >= 2) throw new Error('Two review rounds used; user decision required');
  return state.third_party_reviews.length + 1;
}

export function storeReview(runDir, state, reviewer, receipt, log, round, meta = {}) {
  const review = {
    round,
    reviewer,
    adapter: meta.adapter,
    display_name: meta.display_name ?? state.config_snapshot?.reviewer?.display_name ?? null,
    model: meta.model ?? null,
    effort: meta.effort ?? null,
    snapshot_id: state.snapshot_id,
    ...receipt,
    raw_output: meta.raw_output ?? '',
    ...(meta.started_at ? { started_at: meta.started_at, finished_at: new Date().toISOString() } : {}),
    ...(meta.review_started_at ? { review_started_at: meta.review_started_at } : {}),
    ...(meta.thinking ? { thinking: meta.thinking } : {}),
    ...(meta.usage ? { usage: meta.usage } : {}),
    ...(meta.timings_ms ? { timings_ms: meta.timings_ms } : {}),
    ...(meta.metrics ? { metrics: meta.metrics } : {}),
    ...(meta.reviewer_session_id ? { reviewer_session_id: meta.reviewer_session_id } : {}),
  };
  const header = meta.timings_ms ? 'timings_ms=' + JSON.stringify(meta.timings_ms) + '\n' : '';
  writeFileAtomic(join(runDir, `third-party-review-${round}.log`), header + log);
  writeJson(join(runDir, `third-party-review-${round}.json`), review);
  state.third_party_reviews[round - 1] = review;
  delete state.pending_external;
  state.final_status = { pass: 'passed', changes_requested: 'blocked', inconclusive: 'inconclusive' }[receipt.verdict];
  state.final_reason = receipt.summary || receipt.verdict;
  saveGate(runDir, state);
  return review;
}

function recordExternal(state, input) {
  const pending = state.pending_external;
  const round = pending ? pending.round : nextRound(state, input.snapshotId);
  let receipt = normalizeReceipt(input.review);
  if (pending) {
    if (pending.snapshot_id !== input.snapshotId || state.snapshot_id !== input.snapshotId) throw new Error('External review belongs to a different snapshot');
    const postStarted = performance.now();
    const changed = workspaceChange(pending.fingerprint, pending.work_dir, ledger(input.runDir));
    if (pending.timings_ms) pending.timings_ms.post_fingerprint_ms = Math.round(performance.now() - postStarted);
    if (changed) receipt = inconclusive('workspace_tampered', changed);
  }
  const rawText = typeof input.review === 'string' ? input.review : JSON.stringify(input.review, null, 2);
  const cfgRev = state.config_snapshot?.reviewer;
  const reviewerId = pending?.reviewer ?? input.reviewer ?? cfgRev.id;
  return storeReview(input.runDir, state, reviewerId, receipt, rawText, round, {
    adapter: pending?.adapter ?? (reviewerId === cfgRev?.id ? cfgRev.adapter : undefined),
    display_name: pending?.display_name ?? cfgRev?.display_name ?? null,
    model: nonblank(input.model) ? input.model.trim() : (pending?.model ?? cfgRev?.model ?? null),
    effort: nonblank(input.effort) ? input.effort.trim() : (pending?.effort ?? cfgRev?.effort ?? null),
    timings_ms: pending?.timings_ms,
    started_at: pending?.started_at,
    raw_output: rawText,
  });
}

function finalize(state, input) {
  const blocked = (reason) => ({ ok: false, final_status: state.final_status, reason });
  if (state.final_status === 'skipped_unconfigured' && !state.gate_locked) return { ok: true, final_status: state.final_status };
  if (!['skipped_low', 'passed', 'closed_by_user'].includes(state.final_status)) return blocked(state.final_reason || state.final_status);
  if (state.final_status === 'closed_by_user' && !state.snapshot_id) return { ok: true, final_status: state.final_status, reason: state.final_reason };
  const current = input.workDir ? computeSnapshot(input.workDir, input.runDir, false, state.baseline_head).snapshot_id : input.snapshotId;
  if (!current || !state.snapshot_id || current !== state.snapshot_id) return blocked('Current snapshot differs or is missing; capture and assess the latest code');
  if (state.final_status === 'skipped_low' && (state.gate_locked || state.assessment?.snapshot_id !== current || state.assessment.decision !== 'skip_low')) {
    return blocked('Missing current low-risk decision or gate already locked');
  }
  if (state.final_status === 'passed') {
    const latest = state.third_party_reviews.at(-1);
    if (latest?.snapshot_id !== current || normalizeReceipt(latest).verdict !== 'pass') {
      return blocked('Current snapshot has no matching PASS without unresolved [BLOCKING] findings');
    }
  }
  return { ok: true, snapshot_id: current, final_status: state.final_status, reason: state.final_reason };
}

export async function gateAction(action, input) {
  const { runDir } = input;
  if (action === 'check-config' && !runDir) return checkConfig();
  if (!runDir) throw new Error('RunDir is required');
  const result = await withGate(runDir, () => {
    const batchId = input.batchId?.trim() || null;
    // Dispatch also captures per-subtask baselines before any gate is opened.
    if (action === 'capture-baseline' && !batchId) return captureBaseline(input.workDir, runDir);
    let state;
    try {
      state = readGate(runDir);
    } catch (error) {
      if (action !== 'finalize') throw error;
      return { ok: false, reason: 'Cannot verify final snapshot: ' + error.message };
    }
    if (batchId && state?.batch_id && state.batch_id !== batchId) {
      throw new Error(`BatchId conflict: gate-state.json belongs to "${state.batch_id}", received "${batchId}"`);
    }
    if (action === 'assess' && state) return { prepared: prepareAssessment(state, input, batchId), context: scoreContext(state, runDir) };
    const newBinding = state && batchId && !state.batch_id;
    if (newBinding) state.batch_id = batchId;
    if (action === 'capture-baseline') {
      const result = captureBaseline(input.workDir, runDir);
      if (!state) checkConfig(runDir, null, batchId);
      else if (newBinding) saveGate(runDir, state);
      return result;
    }
    if (action === 'check-config') {
      const result = checkConfig(runDir, state, batchId);
      if (newBinding && state.gate_locked) saveGate(runDir, state);
      return result;
    }
    if (action === 'finalize') {
      try {
        if (!state) return { ok: false, reason: 'Missing gate-state.json' };
        const result = finalize(state, input);
        if (newBinding) saveGate(runDir, state);
        return result;
      } catch (error) {
        return { ok: false, reason: 'Cannot verify final snapshot: ' + error.message };
      }
    }
    if (!state) throw new Error('Missing gate-state.json; run check-config first');
    switch (action) {
      case 'close-by-user':
        if (!nonblank(input.reason)) throw new Error('Explicit user decision and reason required');
        if (input.workDir) snapshot(state, input);
        state.final_status = 'closed_by_user';
        state.final_reason = input.reason;
        delete state.pending_external;
        saveGate(input.runDir, state);
        return { ok: true, final_status: state.final_status, reason: state.final_reason };
      case 'snapshot':
      case 'record-score':
        requireScorableGate(state);
        return action === 'snapshot' ? snapshot(state, input) : recordScore(state, input);
      case 'record-review': return recordExternal(state, input);
      default: throw new Error(`Unknown gate action: ${action}`);
    }
  });
  if (action === 'assess') {
    const { prepared, context } = result;
    return { ...(prepared.next_action ? prepared : await commitAssessment(input, prepared)), ...context };
  }
  return result;
}

if (isMainModule(import.meta.url)) {
  await jsonCli(gateAction);
  // PowerShell waits for exit. An aborted fetch can leave its TLS handshake alive after the receipt.
  if (process.argv[2] === 'assess') process.stdout.end(() => process.exit());
}
