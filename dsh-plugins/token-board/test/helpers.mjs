// Synthetic Codex JSONL fixtures. Only the whitelisted record shapes are produced.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const unix = text => Math.floor(Date.parse(text) / 1000);

export function usage(input, output, { cached = 0, write = 0, reasoning = 0 } = {}) {
  return { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: write, output_tokens: output, reasoning_output_tokens: reasoning, total_tokens: input + output };
}

export const add = (left, right) => Object.fromEntries(Object.keys(left).map(key => [key, left[key] + right[key]]));

export const meta = (timestamp, id, payload = {}) => ({ timestamp, type: 'session_meta', payload: { id, model_provider: 'openai', ...payload } });
export const turn = (timestamp, model) => ({ timestamp, type: 'turn_context', payload: { model } });
export const tier = (timestamp, serviceTier) => ({ timestamp, type: 'event_msg', payload: { type: 'thread_settings_applied', thread_settings: { service_tier: serviceTier } } });

export function count(timestamp, total, last, { ordinal, rateLimits } = {}) {
  return {
    timestamp, ...(ordinal === undefined ? {} : { ordinal }), type: 'event_msg',
    payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last }, ...(rateLimits === undefined ? {} : { rate_limits: rateLimits }) },
  };
}

// Builds cumulative token_count records from per-request usage.
export function counts(steps, start = usage(0, 0)) {
  let total = start;
  return steps.map(([timestamp, last, options]) => {
    total = add(total, last);
    return count(timestamp, total, last, options);
  });
}

export const limits = (used, resetsAt, { limitId = 'codex', planType = 'plus', weekly = true } = {}) => ({
  limit_id: limitId, limit_name: null, plan_type: planType,
  primary: { used_percent: 40, window_minutes: 300, resets_at: resetsAt - 3600 },
  secondary: weekly ? { used_percent: used, window_minutes: 10080, resets_at: resetsAt } : null,
});

export function codexHome() {
  const root = mkdtempSync(join(tmpdir(), 'token-board-test-'));
  const sessions = join(root, 'sessions', '2026', '11');
  mkdirSync(sessions, { recursive: true });
  return {
    root,
    write(name, records) {
      const path = join(sessions, name);
      writeFileSync(path, records.map(record => (typeof record === 'string' ? record : JSON.stringify(record))).join('\n') + '\n');
      return path;
    },
    dispose: () => rmSync(root, { recursive: true, force: true }),
  };
}
