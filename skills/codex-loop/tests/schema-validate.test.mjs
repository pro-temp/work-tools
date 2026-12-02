import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { validateHandoff } from '../scripts/lib/schema-validate.mjs';

const schema = JSON.parse(readFileSync(new URL('../references/codex-handoff.schema.json', import.meta.url)));
const initial = { status: 'done', summary: 'complete', root_cause: null, changed_files: [], guards_and_fallbacks: [], verification: [],
  assumptions: [], design_concerns: [], unverified_gaps: [], questions: [], permission_request: null, review_responses: [] };
const accept = { id: 'R1', stance: 'accept', rationale: 'verified', evidence: '', codex_proposal: '', applied: true };
const partial = { id: 'R2', stance: 'partial', rationale: 'different owner', evidence: 'caller:3', codex_proposal: 'keep write boundary', applied: false };
const reject = { ...partial, id: 'R3', stance: 'reject' };
const valid = (responses, kind = 'implement') => validateHandoff({ ...initial, review_responses: responses }, schema, kind).valid;

test('strict object schemas and empty first-turn payloads', () => {
  function check(node) {
    if (node.properties) {
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
      Object.values(node.properties).forEach(check);
    }
    if (node.items) check(node.items);
    if (node.anyOf) node.anyOf.forEach(check);
  }
  check(schema);
  for (const kind of ['implement', 'review', 'plan']) assert.equal(valid([], kind), true);
  const { review_responses, ...old } = initial;
  assert.equal(validateHandoff(old, schema).valid, false);
});

test('mixed rework responses, normalized IDs and stance-specific proof', () => {
  assert.equal(valid([accept, partial, reject]), true);
  assert.equal(valid([{ ...partial, applied: true }]), true);
  for (const bad of [[{ ...accept, id: '  ' }], [accept, { ...reject, id: ' r1 ' }], [{ ...partial, rationale: '\t' }],
    [{ ...accept, applied: false }], [{ ...reject, applied: true }], [{ ...accept, stance: 'other' }], [{ ...accept, extra: 1 }],
    ...[partial, reject].flatMap((r) => [[{ ...r, evidence: ' ' }], [{ ...r, codex_proposal: ' ' }]])]) assert.equal(valid(bad), false);
  assert.equal(valid([accept], 'PLAN'), false);
});

test('original read-only and three-state constraints still apply', () => {
  for (const kind of ['plan', 'review']) assert.equal(validateHandoff({ ...initial, changed_files: [{ path: 'f', change: 'edited' }] }, schema, kind).valid, false);
  for (const status of ['needs_input', 'needs_permission']) assert.equal(validateHandoff({ ...initial, status }, schema).valid, false);
  const permission_request = { action: 'publish', commands_or_paths: ['publish'], reason: 'external', reversible: false };
  assert.equal(validateHandoff({ ...initial, status: 'needs_permission', permission_request }, schema).valid, true);
  assert.equal(validateHandoff({ ...initial, permission_request }, schema).valid, false);
});
