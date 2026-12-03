import { accessSync, constants, statSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { readDshPatches } from './dsh-patch.mjs';
import { isMainModule } from './slots.mjs';
import { jsonCli, readOptional, withFileLock, writeJson } from './review-io.mjs';

export const defaultGate = Object.freeze({ enabled: true, threshold: 6, high_risk_floor: 3, assessor_model: 'flash' });
const dshWindowsPath = 'D:\\Program Files\\dsh\\resources\\runtime\\cli\\bin\\dsh.cmd';
export const nonblank = (value) => typeof value === 'string' && Boolean(value.trim());
export const inRange = (value, max) => Number.isInteger(value) && value >= 0 && value <= max;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function fields(value, allowed, name) {
  check(isRecord(value), `${name} must be an object`);
  for (const key of Object.keys(value)) check(allowed.includes(key), `Unknown ${name} field: ${key}`);
}

export function configPath() {
  return resolve(process.env.CODEX_LOOP_CONFIG || join(homedir(), '.config', 'codex-loop', 'config.json'));
}

function validateConfig(value) {
  fields(value, ['version', 'risk_gate', 'third_party_reviewers'], 'config');
  check(value.version === 1, 'Expected config version 1');
  const gate = value.risk_gate;
  fields(gate, Object.keys(defaultGate), 'risk_gate');
  check(typeof gate.enabled === 'boolean' && inRange(gate.threshold, 10) && inRange(gate.high_risk_floor, 4)
    && nonblank(gate.assessor_model), 'Invalid risk_gate (enabled, threshold 0–10, high_risk_floor 0–4, assessor_model)');
  const group = value.third_party_reviewers;
  fields(group, ['default', 'reviewers'], 'third_party_reviewers');
  check(isRecord(group.reviewers), 'reviewers must be a record');
  check(group.default === null || (nonblank(group.default) && Object.hasOwn(group.reviewers, group.default)), 'Unknown default reviewer');
  for (const [id, r] of Object.entries(group.reviewers)) {
    check(nonblank(id), 'Reviewer ID is required');
    fields(r, ['enabled', 'display_name', 'adapter', 'command', 'args_template', 'prompt_delivery', 'permission_mode',
      'approval_policy', 'patch_file', 'sync_profile', 'model', 'effort', 'server_name', 'tool_name', 'timeout_sec', 'extra_env', 'notes'], id);
    check(typeof r.enabled === 'boolean' && nonblank(r.display_name), `${id}: enabled and display_name required`);
    check(['cli', 'dsh-headless', 'mcp'].includes(r.adapter), `${id}: unknown adapter`);
    for (const key of ['command', 'server_name', 'tool_name']) {
      if (key in r) check(nonblank(r[key]), `${id}: invalid ${key}`);
    }
    for (const key of ['permission_mode', 'approval_policy', 'patch_file', 'model', 'effort']) {
      if (key in r) check(r[key] === null || nonblank(r[key]), `${id}: invalid ${key}`);
    }
    if (r.sync_profile != null) check(typeof r.sync_profile === 'string' && /^[A-Za-z0-9._-]+$/.test(r.sync_profile)
      && r.sync_profile !== '.' && r.sync_profile !== '..', `${id}: invalid sync_profile`);
    if ('notes' in r) check(typeof r.notes === 'string', `${id}: invalid notes`);
    if ('timeout_sec' in r) check(r.timeout_sec === null || (Number.isInteger(r.timeout_sec) && r.timeout_sec > 0 && r.timeout_sec * 1000 <= 2147483647), `${id}: invalid timeout_sec`);
    if ('extra_env' in r) check(isRecord(r.extra_env) && Object.entries(r.extra_env).every(([k, v]) =>
      k.length && !/[=\0]/.test(k) && typeof v === 'string' && !v.includes('\0')), `${id}: invalid extra_env`);
    if ('args_template' in r) check(Array.isArray(r.args_template) && r.args_template.every((a) => typeof a === 'string'), `${id}: invalid args_template`);
    if ('prompt_delivery' in r) check(['stdin', 'arg_file', 'arg_inline'].includes(r.prompt_delivery), `${id}: unknown prompt_delivery`);
    if (r.enabled && r.adapter === 'cli') {
      check(nonblank(r.command), `${id}: cli requires command`);
      const placeholder = { arg_file: '{prompt_file}', arg_inline: '{prompt}' }[r.prompt_delivery];
      if (placeholder) check(r.args_template?.some((arg) => arg.includes(placeholder)), `${id}: args_template needs ${placeholder}`);
    }
    if (r.enabled && r.adapter === 'mcp') check(nonblank(r.server_name) && nonblank(r.tool_name), `${id}: MCP requires server_name and tool_name`);
  }
  return value;
}

export function readConfig() {
  const path = configPath();
  const bytes = readOptional(path);
  if (bytes === null) return { configured: false, version: 1, risk_gate: { ...defaultGate }, third_party_reviewers: { default: null, reviewers: {} } };
  try {
    return { configured: true, ...validateConfig(JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))) };
  } catch (error) {
    throw new Error(`Invalid config ${path}: ${error.message}`);
  }
}

export function selectedReviewer({ third_party_reviewers: group }) {
  if (group.default !== null && group.reviewers[group.default].enabled) return group.default;
  return Object.keys(group.reviewers).find((id) => group.reviewers[id].enabled) ?? null;
}

function executable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch (error) {
    if (['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) return false;
    throw error;
  }
}

export function reviewerCommand(reviewer) {
  const command = reviewer.adapter === 'dsh-headless' ? reviewer.command ?? 'dsh' : reviewer.command;
  if (!command) return null; // A disabled CLI entry may be saved before its command is selected.
  const paths = isAbsolute(command) || dirname(command) !== '.' || command.startsWith('.')
    ? [resolve(dirname(configPath()), command)]
    : (process.env.PATH || '').split(delimiter).filter(Boolean).map((dir) => join(dir, command));
  const extensions = process.platform === 'win32' && !extname(command)
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const path of paths) {
    for (const extension of extensions) {
      if (executable(path + extension)) return path + extension;
    }
  }
  if (!reviewer.command && process.platform === 'win32' && executable(dshWindowsPath)) return dshWindowsPath;
  return null;
}

export function reviewerPatch(reviewer) {
  return reviewer.patch_file ? resolve(dirname(configPath()), reviewer.patch_file) : null;
}

export function reviewerSettings(reviewer) {
  const patch = reviewerPatch(reviewer);
  if (reviewer.adapter !== 'dsh-headless') {
    return { patch, dsh: {}, metadata: { model: reviewer.model ?? null, effort: reviewer.effort ?? null } };
  }
  const dsh = readDshPatches(reviewer, patch);
  return { patch, dsh, metadata: {
    model: reviewer.model?.trim() ?? dsh.model ?? null,
    effort: reviewer.effort?.trim() ?? dsh.effort ?? null,
  } };
}

function doctor(config) {
  const reviewers = Object.entries(config.third_party_reviewers.reviewers).map(([id, r]) => {
    const command = r.adapter === 'mcp' ? null : reviewerCommand(r);
    const available = r.adapter === 'mcp' ? nonblank(r.server_name) && nonblank(r.tool_name) : command !== null;
    const info = { id, enabled: r.enabled, adapter: r.adapter, command };
    if (r.adapter === 'dsh-headless' && r.sync_profile) {
      const { patch, dsh, metadata } = reviewerSettings(r);
      return { ...info, patch, sync_profile: r.sync_profile, sync_patch: dsh.syncPatch, ...metadata, available: available && !dsh.error };
    }
    const patch = reviewerPatch(r);
    const patchExists = patch === null || statSync(patch, { throwIfNoEntry: false })?.isFile() === true;
    return { ...info, patch, available: available && patchExists };
  });
  return { ok: reviewers.every((r) => !r.enabled || r.available), configured: config.configured, reviewers,
    reminders: ['使用只读预设，核对 headless profile 和 patch 的工具权限。', '由本机预先配置凭据，doctor 不调用模型。MCP 连接由主控检查。'] };
}

export async function configAction(action, input) {
  if (action === 'doctor') return doctor(readConfig());
  if (action === 'show') return readConfig();
  return withFileLock(configPath(), () => {
    const { configured, ...config } = readConfig();
    const group = config.third_party_reviewers;
    const id = input.reviewer;
    switch (action) {
      case 'clear':
        if (configured) unlinkSync(configPath());
        return { ok: true, configured: false };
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
