import cli from './cli.mjs';
import mcp from './mcp.mjs';
import dsh from './dsh-headless.mjs';

export { resolveExecutable } from './shared.mjs';

const adapters = new Map([['cli', cli], ['mcp', mcp], ['dsh-headless', dsh]]);
export const getAdapter = (name) => adapters.get(name);
export const adapterNames = () => [...adapters.keys()];

// The original flat v1 schema accepted these fields even on another adapter.
const v1Fields = ['command', 'args_template', 'prompt_delivery', 'server_name', 'tool_name',
  'permission_mode', 'approval_policy', 'patch_file', 'sync_profile'];

export function validateReviewer(reviewer, id, commonFields, helpers) {
  const adapter = getAdapter(reviewer?.adapter);
  helpers.check(adapter, `${id}: unknown adapter`);
  helpers.fields(reviewer, [...commonFields, ...v1Fields, ...adapter.allowedFields], id);
  // Each owner checks its legacy field types on all entries and enablement on its own.
  for (const owner of adapters.values()) owner.validate(reviewer, id, helpers);
}
