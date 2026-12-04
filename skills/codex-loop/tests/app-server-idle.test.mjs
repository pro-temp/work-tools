import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { temporary } from './fixture.mjs';

const runner = fileURLToPath(new URL('../scripts/lib/app-server-runner.mjs', import.meta.url));
const schema = fileURLToPath(new URL('../references/codex-handoff.schema.json', import.meta.url));
const handoff = { status: 'done', summary: 'stream', root_cause: null, changed_files: [], guards_and_fallbacks: [],
  review_responses: [], verification: [], assumptions: [], design_concerns: [], unverified_gaps: [], questions: [], permission_request: null };

function mockServer(scenario, handoff) {
  const send = msg => console.log(JSON.stringify(msg));
  const turnId = 'turn-1';
  const notify = (method, data) => send({ method, params: { turnId, ...data } });
  const item = { id: 'answer', type: 'agentMessage', phase: scenario === 'commentary' ? 'commentary' : 'final_answer' };
  const terminal = { id: turnId, status: 'completed', items: [{ ...item, phase: 'final_answer',
    text: JSON.stringify({ ...handoff, summary: 'server' }) }] };
  let readCount = 0;
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const { method, params, id } = JSON.parse(line);
    const reply = result => send({ id, result });
    if (method === 'thread/start') reply({ thread: { id: 'thread-1', name: 'mock', section: 'mock' } });
    else if (method === 'turn/start') {
      const startBody = () => {
        notify('turn/started', { turn: { id: turnId } });
        notify('item/started', { item });
        const text = scenario === 'partial' ? '{' : scenario === 'invalid' ? '{}' : JSON.stringify(handoff);
        notify('item/agentMessage/delta', { itemId: item.id, delta: text.slice(0, 8) });
        notify('item/agentMessage/delta', { itemId: item.id, delta: text.slice(8) });
        if (scenario === 'command') notify('item/started', { item: { id: 'cmd', type: 'commandExecution', status: 'inProgress' } });
        if (scenario === 'mcp') notify('item/started', { item: { id: 'mcp-1', type: 'mcpToolCall', status: 'inProgress', server: 's', tool: 't' } });
        if (scenario === 'file_change') notify('item/started', { item: { id: 'fc-1', type: 'fileChange', status: 'inProgress', changes: [] } });
        if (scenario === 'remote_file_change') setTimeout(() => notify('turn/completed', { turn: terminal }), 600);
        else if (scenario === 'remote_busy_timeout') setTimeout(() => notify('turn/completed', { turn: terminal }), 11_000);
        else if (!['completed', 'stalled', 'timeout', 'async_start', 'steer_boundary'].includes(scenario)) {
          setTimeout(() => notify('turn/completed', { turn: terminal }), 800);
        }
      };
      if (scenario === 'async_start') {
        reply({});
        setTimeout(startBody, 25);
      } else {
        reply({ turn: { id: turnId } });
        startBody();
      }
    } else if (method === 'turn/steer') {
      reply({});
      const cid = params.clientUserMessageId || params.client_user_message_id || 'steer-1';
      notify('item/completed', { item: { id: 'user-steer-1', type: 'userMessage', clientId: cid, content: 'recheck' } });
      setTimeout(() => {
        const postItem = { id: 'answer-2', type: 'agentMessage', phase: 'final_answer',
          text: JSON.stringify({ ...handoff, summary: 'post-steer' }) };
        notify('item/completed', { item: postItem });
        notify('turn/completed', { turn: { id: turnId, status: 'completed', items: [postItem] } });
      }, 650);
    } else if (method === 'thread/read') {
      readCount++;
      require('node:assert/strict').deepEqual(params, { threadId: 'thread-1', includeTurns: true });
      require('node:fs').appendFileSync('reads', 'read\n');
      if (scenario === 'timeout') return;
      if (scenario === 'remote_file_change') {
        reply({ thread: { turns: [{ id: turnId, status: 'inProgress', items: [{ id: 'fc-r', type: 'fileChange', status: 'inProgress' }] }] } });
        return;
      }
      if (scenario === 'remote_busy_timeout') {
        if (readCount === 1) {
          reply({ thread: { turns: [{ id: turnId, status: 'inProgress', items: [{ id: 'mcp-r', type: 'mcpToolCall', status: 'inProgress' }] }] } });
        }
        return;
      }
      reply({ thread: { turns: [scenario === 'completed' ? terminal : { id: turnId, status: 'inProgress', items: [] }] } });
    } else if (id) reply({});
  });
}

for (const scenario of ['completed', 'stalled', 'async_start', 'timeout', 'partial', 'invalid', 'commentary', 'command', 'mcp', 'file_change', 'remote_file_change', 'remote_busy_timeout']) {
  test('app-server idle stream — ' + scenario, t => {
    const dir = temporary(t);
    const mock = join(dir, 'codex.cjs');
    writeFileSync(mock, `(${mockServer})(${JSON.stringify(scenario)}, ${JSON.stringify(handoff)});`);
    const config = { cli_path: process.execPath, cli_prefix_args: [mock], schema_file: schema, prompt_file: join(dir, 'prompt'),
      codex_home: dir, work_dir: dir, run_dir: dir, attempt_id: randomUUID(), turn_tag: 'idle', requested_mode: 'readonly',
      status_file: join(dir, 'status.json'), handoff_file: join(dir, 'handoff.json'), events_file: join(dir, 'events'),
      stderr_file: join(dir, 'stderr') };
    writeFileSync(config.prompt_file, 'mock');
    const path = join(dir, 'config.json');
    writeFileSync(path, JSON.stringify(config));
    writeFileSync(join(dir, 'reads'), '');
    const result = spawnSync(process.execPath, [runner, path], { encoding: 'utf8', windowsHide: true, timeout: 30000,
      env: { ...process.env, CODEX_LOOP_SLOTS_FILE: join(dir, 'slots'), CODEX_LOOP_FINAL_ANSWER_IDLE_MS: '120',
        CODEX_LOOP_FINAL_ANSWER_STALL_MS: '250' } });
    assert.equal(result.status, 0, String(result.error || result.stderr || result.stdout));
    const recovered = ['stalled', 'async_start', 'timeout'].includes(scenario);
    const expectedRead = recovered || ['completed', 'remote_file_change', 'remote_busy_timeout'].includes(scenario);
    assert.deepEqual(JSON.parse(readFileSync(config.handoff_file)), { ...handoff, summary: recovered ? 'stream' : 'server' });
    assert.equal(Boolean(readFileSync(join(dir, 'reads'), 'utf8')), expectedRead);
    const events = readFileSync(config.events_file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.equal(events.filter(e => e.type === 'turn.completed').length, 1);
    const recovery = events.filter(e => e.type === 'turn.recovered_after_idle');
    assert.equal(recovery.length, Number(recovered));
    if (scenario === 'timeout' || scenario === 'remote_busy_timeout') {
      assert.match(events.find(e => e.type === 'turn.idle_probe_failed').message, /RPC timeout/);
    }
    if (recovery.length) assert.ok(recovery[0].idle_ms >= 250);
  });
}

test('app-server idle stream — applied steer invalidates pre-steer answer', async t => {
  const { spawn } = await import('node:child_process');
  const net = await import('node:net');
  const dir = temporary(t);
  const mock = join(dir, 'codex.cjs');
  writeFileSync(mock, `(${mockServer})('steer_boundary', ${JSON.stringify(handoff)});`);
  const config = { cli_path: process.execPath, cli_prefix_args: [mock], schema_file: schema, prompt_file: join(dir, 'prompt'),
    codex_home: dir, work_dir: dir, run_dir: dir, attempt_id: randomUUID(), turn_tag: 'idle', requested_mode: 'readonly',
    status_file: join(dir, 'status.json'), handoff_file: join(dir, 'handoff.json'), events_file: join(dir, 'events'),
    stderr_file: join(dir, 'stderr') };
  writeFileSync(config.prompt_file, 'mock');
  const cfgPath = join(dir, 'config.json');
  writeFileSync(cfgPath, JSON.stringify(config));
  writeFileSync(join(dir, 'reads'), '');
  const child = spawn(process.execPath, [runner, cfgPath], {
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    env: { ...process.env, CODEX_LOOP_SLOTS_FILE: join(dir, 'slots'), CODEX_LOOP_FINAL_ANSWER_IDLE_MS: '120',
      CODEX_LOOP_FINAL_ANSWER_STALL_MS: '250' },
  });
  const controlFile = join(dir, 'idle.control.json');
  const deadline = Date.now() + 10_000;
  let ctrl;
  while (Date.now() < deadline) {
    try {
      const ev = readFileSync(config.events_file, 'utf8');
      if (ev.includes('turn.started')) { ctrl = JSON.parse(readFileSync(controlFile, 'utf8')); break; }
    } catch {}
    await new Promise(r => setTimeout(r, 20));
  }
  assert.ok(ctrl?.pipe, 'control pipe ready');
  await new Promise((resolve, reject) => {
    const sock = net.connect(ctrl.pipe, () => {
      sock.write(JSON.stringify({ token: ctrl.token, action: 'steer', message: 'recheck', client_message_id: 'steer-1' }) + '\n');
    });
    sock.once('data', () => { sock.end(); resolve(); });
    sock.once('error', reject);
  });
  const code = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(config.handoff_file)), { ...handoff, summary: 'post-steer' });
  assert.equal(readFileSync(join(dir, 'reads'), 'utf8'), '');
});
