// Run with the installed DSH Electron in Node mode, passing its runtime directory as argv[2].
const assert = require('node:assert/strict');
const { createRequire, registerHooks } = require('node:module');
const { join, resolve } = require('node:path');
const { mock } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { pathToFileURL } = require('node:url');

// Simulate an adapter which receives cancellation but cannot settle its current read yet.
function stalledAnswer() {
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  return {
    started: started.promise,
    release: reply.resolve,
    respond(options) { started.resolve(options.signal); return reply.promise; },
  };
}

async function openTestSession(root, runtime) {
  const { SessionStore, checkSessionLog } = runtime('@deepseek-ai/dsh-session');
  const id = 'prediction-test';
  if (SessionStore) {
    await root.plugin(SessionStore);
    return root.sessions.create(id);
  }

  // DSH 0.3 separates the store from its writable data. Keep the fixture in memory.
  const { ArraySessionData, SessionDataService } = runtime('@deepseek-ai/dsh-session-data');
  class MemoryData extends SessionDataService {
    async createData(header) {
      return new ArraySessionData(checkSessionLog(header.id, header, [], undefined, 'snapshot'), this);
    }
  }
  await root.plugin(MemoryData);
  await root.plugin(runtime('@deepseek-ai/dsh-session-store').SessionStore);
  const data = await root.sessionData.create(id);
  root.effect(() => () => data.close(), 'Close prediction fixture data');
  const session = root.sessions.prepare(data, { mode: 'create' });
  await data.flush();
  root.effect(() => root.sessions.enter(session), 'Detach prediction fixture');
  root.sessions.announce(session);
  return session;
}

async function main() {
  const runtime = createRequire(join(process.argv[2], 'package.json'));
  const protocol = '@deepseek-ai/dsh-typert-protocol';
  const protocolUrl = pathToFileURL(runtime.resolve(protocol)).href;
  const hook = registerHooks({ resolve(name, context, next) {
    return next(name === protocol ? protocolUrl : name, context);
  } });
  const { Context } = runtime('@deepseek-ai/cordis');
  const { TypertRegistry } = runtime('@deepseek-ai/dsh-typert-registry');
  const { RemoteAccessService } = runtime('@deepseek-ai/dsh-api-remote-access');
  const { TypertGatewayService } = runtime('@deepseek-ai/dsh-api-gateway');
  const { Peer } = runtime('@deepseek-ai/dsh-client-connection');
  const { LlmRuntime, LlmAdapter, createUserMessage, createAssistantMessage } = runtime('@deepseek-ai/dsh-llm');
  const plugin = await import(pathToFileURL(resolve(__dirname, '../composer-predictions/index.js')));
  const root = new Context();
  const calls = [];
  const suggestion = 'Show me the smaller fix.';
  const normal = () => JSON.stringify({ suggestion });
  let answer = normal;
  class Fixture extends LlmAdapter {
    async *stream(options) {
      calls.push(options);
      const text = await answer(options);
      yield { type: 'block-start', index: 0, blockType: 'text' };
      yield { type: 'text-delta', index: 0, text };
      yield { type: 'block-end', index: 0, block: { type: 'text', text } };
      yield { type: 'finish', reason: { kind: 'stop' } };
    }
  }

  try {
    for (const service of [TypertRegistry, RemoteAccessService, TypertGatewayService, LlmRuntime]) {
      await root.plugin(service);
    }
    const session = await openTestSession(root, runtime);
    await root.plugin({ inject: ['llm'], apply(ctx) { ctx.llm.registerAdapter(['fixture'], new Fixture()); } });
    const fiber = root.plugin(plugin);
    await fiber;
    const owner = new Peer(root, { principal: { kind: 'owner' } });
    const invoke = (turnNumber, signal, peer = owner, sessionId = session.id) => root.typertGateway.invoke({
      namespace: 'composerPredictions', method: 'predict', args: { sessionId, turnNumber }, peer, signal,
    });
    const exchange = (turn, reason = { kind: 'completed' }, target = session) => {
      target.append('turn/start', { turn });
      target.append('user/message', createUserMessage({
        source: { kind: 'user' }, content: [{ type: 'text', text: 'Explain the issue' }],
      }), { surfaceOp: 'append' });
      target.append('step/start', { turn, step: 1 });
      target.append('assistant/message', { turn, step: 1, stream: [], message: createAssistantMessage({
        source: { kind: 'model', provider: 'fixture', model: 'qa' },
        content: [{ type: 'reasoning', text: 'private reasoning' }, { type: 'text', text: 'There are two possible fixes.' }],
      }) }, { surfaceOp: 'append' });
      target.append('step/end', { turn, step: 1 });
      target.append('turn/end', { turn, reason });
    };
    assert.equal(await invoke(1), null);
    exchange(1);
    assert.deepEqual(await Promise.all([invoke(1), invoke(1)]), [suggestion, suggestion]);
    assert.equal(await invoke(1), suggestion);
    assert.equal(calls.length, 1);
    assert.deepEqual([calls[0].provider, calls[0].model], ['fixture', 'qa']);
    assert.equal(calls[0].purpose, 'composer-prediction');
    assert.equal(calls[0].tools, undefined);
    assert.deepEqual(JSON.parse(calls[0].messages[0].content[0].text), {
      user: 'Explain the issue', assistant: 'There are two possible fixes.',
    });
    await assert.rejects(invoke(1, undefined, new Peer(root, { principal: { kind: 'test-guest' } })),
      { code: 'remote-access/denied' });
    await assert.rejects(invoke(-1), { code: 'composer-predictions/invalid-turn' });

    exchange(2, { kind: 'blocked' });
    assert.equal(await invoke(2), null);
    assert.equal(await invoke(1), null);
    exchange(3);
    answer = () => '{"suggestion":null}';
    assert.equal(await invoke(3), null);
    exchange(4);
    answer = () => 'not JSON';
    await assert.rejects(invoke(4), { code: 'composer-predictions/model-error', details: {} });
    answer = normal;
    assert.equal(await invoke(4), suggestion);

    // Both requests target one slow model call. Closing one window preserves the other.
    const waiting = Promise.withResolvers();
    answer = async options => {
      waiting.resolve(options.signal);
      await delay(10_000, undefined, { signal: options.signal });
      return normal();
    };
    exchange(5);
    const first = new AbortController();
    const second = new AbortController();
    const firstDone = invoke(5, first.signal).catch(error => error.code);
    const secondDone = invoke(5, second.signal).catch(error => error.code);
    const modelSignal = await waiting.promise;
    first.abort();
    await firstDone;
    assert.equal(modelSignal.aborted, false);
    second.abort();
    await secondDone;
    assert.equal(modelSignal.aborted, true);

    const started = Promise.withResolvers();
    answer = async options => {
      started.resolve(options.signal);
      await delay(10_000, undefined, { signal: options.signal });
      return normal();
    };
    const old = invoke(5);
    const oldSignal = await started.promise;
    exchange(6);
    assert.equal(await old, null);
    assert.equal(oldSignal.aborted, true);
    const slow = stalledAnswer();
    const deadline = new AbortController();
    const nativeTimeout = AbortSignal.timeout;
    const clock = mock.method(AbortSignal, 'timeout', ms =>
      ms === 30_000 && !deadline.signal.aborted ? deadline.signal : nativeTimeout(ms));
    const callsBeforeTimeout = calls.length;
    try {
      answer = slow.respond;
      const waiters = Promise.allSettled([invoke(6), invoke(6)]);
      const slowSignal = await slow.started;
      deadline.abort(new DOMException('Deadline reached', 'TimeoutError'));
      assert.equal(slowSignal.aborted, true);
      const results = await Promise.race([waiters, delay(1000, [], { ref: false })]);
      assert.deepEqual(results.map(result => result.reason?.code),
        ['composer-predictions/timeout', 'composer-predictions/timeout']);
      answer = normal;
      assert.equal(await invoke(6), suggestion);
    } finally {
      clock.mock.restore();
      slow.release('{"suggestion":"Discard this late answer."}');
    }
    await delay(0);
    assert.equal(await invoke(6), suggestion);
    assert.equal(calls.length, callsBeforeTimeout + 2);

    exchange(7);
    const closing = stalledAnswer();
    answer = closing.respond;
    const outstanding = invoke(7).catch(error => error.code);
    const unloadSignal = await closing.started;
    try {
      const disposed = fiber.dispose().then(() => true);
      assert.equal(await Promise.race([disposed, delay(1000, false, { ref: false })]), true);
      await outstanding;
      assert.equal(unloadSignal.aborted, true);
      assert.equal(root.get('composerPredictions'), undefined);
    } finally {
      closing.release(normal());
    }
    console.log('Passed: native Host events, Gateway permissions, model routing, visible text only, cache, retry, caller cancellation, next turn, hard deadline, late result and unload.');
  } finally {
    await root.fiber.dispose();
    hook.deregister();
  }
}
const deadline = setTimeout(() => { console.error('Host check timed out'); process.exit(1); }, 25_000);
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => clearTimeout(deadline));
