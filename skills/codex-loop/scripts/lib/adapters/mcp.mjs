import { nonblank } from '../review-io.mjs';
import { parseText, patchDoctor } from './shared.mjs';

export default {
  allowedFields: ['server_name', 'tool_name'],
  validate(r, id, { check }) {
    for (const key of ['server_name', 'tool_name']) {
      if (key in r) check(nonblank(r[key]), `${id}: invalid ${key}`);
    }
    if (r.enabled && r.adapter === 'mcp') check(nonblank(r.server_name) && nonblank(r.tool_name), `${id}: MCP requires server_name and tool_name`);
  },
  resolveMetadata(r) {
    return { model: r.model ?? null, effort: r.effort ?? null };
  },
  doctor(r, { configDir }) {
    return patchDoctor(r, configDir, null, nonblank(r.server_name) && nonblank(r.tool_name));
  },
  prepare(r, { prompt }) {
    return { handledByCoordinator: true, server_name: r.server_name, tool_name: r.tool_name, prompt,
      next_action: 'Call the MCP tool read-only, then gate-codex-loop.ps1 -Action record-review with this SnapshotId.' };
  },
  parseOutput: parseText,
};
