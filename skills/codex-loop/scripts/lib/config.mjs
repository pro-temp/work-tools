import { unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { getAdapter, validateReviewer } from './adapters/index.mjs';
import { validScoreGlob } from './score-globs.mjs';
import { configPath, DEFAULT_MAX_CONCURRENCY, isMainModule } from './slots.mjs';
import { jsonCli, nonblank, readOptional, withFileLock, writeJson } from './review-io.mjs';

export { configPath, DEFAULT_MAX_CONCURRENCY };
export const defaultGate = Object.freeze({ enabled: true, threshold: 6, high_risk_floor: 3, assessor_model: 'flash' });
const jevFields = ['assessor_provider', 'jev_model', 'jev_api_key', 'jev_endpoint', 'jev_timeout_sec', 'jev_long_context'];
const REDACTED = '[REDACTED]';
export const defaultJevModel = 'jev-1.14.0';
export function jevKeySource(gate) {
  if (nonblank(gate.jev_api_key)) return 'config';
  return nonblank(process.env.TYPESAFE_API_KEY) ? 'env' : null;
}
const commonFields = ['enabled', 'display_name', 'adapter', 'model', 'effort', 'timeout_sec', 'extra_env', 'notes'];
export const inRange = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function fields(value, allowed, name) {
  check(isRecord(value), `${name} must be an object`);
  for (const key of Object.keys(value)) check(allowed.includes(key), `Unknown ${name} field: ${key}`);
}

function validateConfig(value) {
  fields(value, ['version', 'max_concurrency', 'risk_gate', 'third_party_reviewers'], 'config');
  check(value.version === 1, 'Expected config version 1');
  if ('max_concurrency' in value) {
    check(Number.isInteger(value.max_concurrency) && value.max_concurrency >= 1, 'Invalid max_concurrency (integer >= 1)');
  }
  const gate = value.risk_gate;
  fields(gate, [...Object.keys(defaultGate), ...jevFields, 'score_exclude_globs'], 'risk_gate');
  if ('score_exclude_globs' in gate) {
    check(Array.isArray(gate.score_exclude_globs) && gate.score_exclude_globs.every(validScoreGlob),
      'Invalid score_exclude_globs: use an array of relative POSIX globs anchored to a directory or a filename stem');
  }
  check(typeof gate.enabled === 'boolean' && inRange(gate.threshold, 10) && inRange(gate.high_risk_floor, 4)
    && nonblank(gate.assessor_model), 'Invalid risk_gate (enabled, threshold 0–10, high_risk_floor 0–4, assessor_model)');
  if ('assessor_provider' in gate) check(['subagent', 'typesafe'].includes(gate.assessor_provider), 'Invalid assessor_provider');
  if ('jev_model' in gate) check(nonblank(gate.jev_model), 'Invalid jev_model');
  if ('jev_api_key' in gate) {
    check(gate.jev_api_key === null || nonblank(gate.jev_api_key), 'Invalid jev_api_key');
    check(gate.jev_api_key !== REDACTED, `risk_gate.jev_api_key cannot store the ${REDACTED} placeholder. Provide a real key or set it to null.`);
  }
  if ('jev_endpoint' in gate) {
    const endpoint = gate.jev_endpoint;
    check(nonblank(endpoint) && /^https?:\/\//i.test(endpoint) && URL.canParse(endpoint), 'Invalid jev_endpoint');
    const url = new URL(endpoint);
    check(url.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Invalid jev_endpoint transport');
  }
  if ('jev_timeout_sec' in gate) check(Number.isInteger(gate.jev_timeout_sec) && gate.jev_timeout_sec > 0
    && gate.jev_timeout_sec * 1000 <= 2147483647, 'Invalid jev_timeout_sec');
  if ('jev_long_context' in gate) check(typeof gate.jev_long_context === 'boolean', 'Invalid jev_long_context');
  const group = value.third_party_reviewers;
  fields(group, ['default', 'reviewers'], 'third_party_reviewers');
  check(isRecord(group.reviewers), 'reviewers must be a record');
  check(group.default === null || (nonblank(group.default) && Object.hasOwn(group.reviewers, group.default)), 'Unknown default reviewer');
  for (const [id, r] of Object.entries(group.reviewers)) {
    check(nonblank(id), 'Reviewer ID is required');
    validateReviewer(r, id, commonFields, { check, fields });
    check(typeof r.enabled === 'boolean' && nonblank(r.display_name), `${id}: enabled and display_name required`);
    for (const key of ['model', 'effort']) {
      if (key in r) check(r[key] === null || nonblank(r[key]), `${id}: invalid ${key}`);
    }
    if ('notes' in r) check(typeof r.notes === 'string', `${id}: invalid notes`);
    if ('timeout_sec' in r) check(r.timeout_sec === null || (Number.isInteger(r.timeout_sec) && r.timeout_sec > 0 && r.timeout_sec * 1000 <= 2147483647), `${id}: invalid timeout_sec`);
    if ('extra_env' in r) {
      check(isRecord(r.extra_env), `${id}: invalid extra_env`);
      for (const [key, value] of Object.entries(r.extra_env)) {
        check(key.length && !/[=\0]/.test(key) && typeof value === 'string' && !value.includes('\0'), `${id}: invalid extra_env`);
        if (key.toUpperCase() === 'TYPESAFE_API_KEY') {
          check(value !== REDACTED, `${id}.extra_env.${key} cannot store the ${REDACTED} placeholder. Provide a real key or remove the entry.`);
        }
      }
    }
  }
  return value;
}

export function readConfig() {
  const path = configPath();
  const bytes = readOptional(path);
  if (bytes === null) {
    return {
      configured: false,
      version: 1,
      max_concurrency: DEFAULT_MAX_CONCURRENCY,
      risk_gate: { ...defaultGate },
      third_party_reviewers: { default: null, reviewers: {} },
    };
  }
  try {
    const parsed = validateConfig(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')));
    return {
      configured: true,
      version: parsed.version,
      max_concurrency: parsed.max_concurrency ?? DEFAULT_MAX_CONCURRENCY,
      risk_gate: parsed.risk_gate,
      third_party_reviewers: parsed.third_party_reviewers,
    };
  } catch (error) {
    // JSON.parse diagnostics can contain excerpts of a malformed credential.
    throw new Error(`Invalid config ${path}: ${error instanceof SyntaxError ? 'Invalid JSON' : error.message}`);
  }
}

export function selectedReviewer({ third_party_reviewers: group }) {
  if (group.default !== null && group.reviewers[group.default].enabled) return group.default;
  return Object.keys(group.reviewers).find((id) => group.reviewers[id].enabled) ?? null;
}

function doctor(config) {
  const configDir = dirname(configPath());
  const reviewers = Object.entries(config.third_party_reviewers.reviewers).map(([id, r]) => ({
    id, enabled: r.enabled, adapter: r.adapter, ...getAdapter(r.adapter).doctor(r, { configDir }),
  }));
  const gate = config.risk_gate;
  const provider = gate.assessor_provider ?? 'subagent';
  const api_key_source = jevKeySource(gate);
  const available = provider === 'subagent' || api_key_source !== null;
  const reminders = ['核对审查者使用的只读工具权限。', '由本机预先配置凭据，doctor 不调用模型。MCP 连接由主控检查。'];
  if (!available) reminders.push('Jev 缺少 API Key，评分将自动退回主控只读子代理。');
  return { ok: reviewers.every((r) => !r.enabled || r.available), configured: config.configured,
    max_concurrency: config.max_concurrency, reviewers,
    assessor: { provider, model: provider === 'typesafe' ? gate.jev_model ?? defaultJevModel : gate.assessor_model,
      api_key_source, configured: available, available, fallback: 'subagent' }, reminders };
}

export async function configAction(action, input) {
  if (action === 'doctor') return doctor(readConfig());
  if (action === 'show') {
    const config = readConfig();
    if (config.risk_gate.jev_api_key) config.risk_gate.jev_api_key = REDACTED;
    for (const reviewer of Object.values(config.third_party_reviewers.reviewers)) {
      for (const key of Object.keys(reviewer.extra_env ?? {})) {
        if (key.toUpperCase() === 'TYPESAFE_API_KEY') reviewer.extra_env[key] = REDACTED;
      }
    }
    return config;
  }
  return withFileLock(configPath(), () => {
    const { configured, ...config } = readConfig();
    const group = config.third_party_reviewers;
    const id = input.reviewer;
    switch (action) {
      case 'clear':
        if (configured) unlinkSync(configPath());
        return { ok: true, configured: false };
      case 'set-concurrency':
        check(Number.isInteger(input.max_concurrency) && input.max_concurrency >= 1, 'Invalid max_concurrency (integer >= 1)');
        config.max_concurrency = input.max_concurrency;
        break;
      case 'set-gate':
        Object.assign(config.risk_gate, input.gate);
        break;
      case 'set-reviewer':
        check(nonblank(id), 'Reviewer ID is required');
        group.reviewers = { ...group.reviewers, [id]: input.settings };
        break;
      case 'set-default':
        group.default = id;
        break;
      case 'enable-reviewer':
      case 'disable-reviewer':
      case 'remove-reviewer':
        check(Object.hasOwn(group.reviewers, id), `Unknown reviewer: ${id}`);
        if (action === 'remove-reviewer') {
          delete group.reviewers[id];
          if (group.default === id) group.default = null;
        } else group.reviewers[id].enabled = action === 'enable-reviewer';
        break;
      default: throw new Error(`Unknown configuration action: ${action}`);
    }
    writeJson(configPath(), validateConfig(config));
    return { ok: true, configured: true };
  });
}

if (isMainModule(import.meta.url)) await jsonCli(configAction);
