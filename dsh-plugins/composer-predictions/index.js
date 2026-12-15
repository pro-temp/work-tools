import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { generatePrediction } from './prediction.js';

export const inject = ['sessions', 'llm'];
const initializers = [];

class ComposerPredictions extends TypertRemoteService {
  constructor(ctx) {
    super(ctx, 'composerPredictions');
    this.llm = ctx.llm;
    this.turns = new Map();
    this.pending = new Set();
    for (const initialize of initializers) initialize.call(this);

    const forget = id => {
      this.turns.get(id)?.job?.controller.abort();
      this.turns.delete(id);
    };
    ctx.on('session/event', (session, event) => {
      if (session.header.origin === 'subagent') return;
      const id = session.id;
      if (event.type === 'turn/start') {
        forget(id);
        this.turns.set(id, { number: event.data.turn, ready: false });
        return;
      }
      const turn = this.turns.get(id);
      if (!turn || turn.ready) return;
      if (event.type === 'user/message' && event.surfaceOp === 'append' && event.data.source.kind === 'user') {
        turn.prompt = event.data;
        turn.reply = undefined;
      }
      if (event.type === 'assistant/message' && event.surfaceOp === 'append') {
        turn.reply = event.data.interrupted ? undefined : event.data.message;
      }
      if (event.type === 'turn/end') {
        if (event.data.reason.kind === 'completed' && turn.prompt && turn.reply) turn.ready = true;
        else forget(id);
      }
    });
    ctx.on('session/disposed', session => forget(session.id));
    ctx.effect(() => async () => {
      for (const id of this.turns.keys()) forget(id);
      await Promise.allSettled(this.pending);
    }, 'composer-predictions: cancel and settle model requests');
  }

  async predict(sessionId, turnNumber, signal) {
    if (!Number.isSafeInteger(turnNumber) || turnNumber < 0) {
      throw new RemoteError('composer-predictions/invalid-turn', 'Expected a turn number.', {});
    }
    const turn = this.turns.get(sessionId);
    if (!turn?.ready || turn.number !== turnNumber) return null;
    if (signal.aborted) return null;
    const job = turn.job ?? this.startPrediction(sessionId, turn);
    if (job.settled) return job.result;

    // Several windows can watch one turn. The final departing caller cancels their shared call.
    job.readers++;
    const left = Promise.withResolvers();
    const onAbort = () => left.resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
    try { return await Promise.race([job.result, left.promise]); }
    finally {
      signal.removeEventListener('abort', onAbort);
      if (--job.readers === 0 && !job.settled) {
        turn.job = undefined;
        job.controller.abort();
      }
    }
  }

  startPrediction(sessionId, turn) {
    const controller = new AbortController();
    const job = { controller, readers: 0, settled: false };
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    // The adapter gets the same signal, but callers and plugin disposal must settle even if it responds late.
    const stopped = Promise.withResolvers();
    const onAbort = () => stopped.reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    job.result = Promise.race([generatePrediction(this.llm, sessionId, turn, signal), stopped.promise]).catch(error => {
      if (controller.signal.aborted) return null;
      if (turn.job === job) turn.job = undefined;
      if (signal.aborted) throw new RemoteError('composer-predictions/timeout', 'The suggestion timed out after 30 seconds.', {});
      throw new RemoteError('composer-predictions/model-error', error.message, {});
    }).finally(() => {
      signal.removeEventListener('abort', onAbort);
      job.settled = true;
      this.pending.delete(job.result);
    });
    turn.job = job;
    this.pending.add(job.result);
    return job;
  }
}

// Bind the Gateway permission to the Session whose transcript supplies the prediction.
Remote({ resources: { session: sessionId => sessionId } })(ComposerPredictions.prototype.predict, {
  kind: 'method', name: 'predict', static: false, private: false,
  addInitializer(initialize) { initializers.push(initialize); },
});

export function apply(ctx) {
  new ComposerPredictions(ctx);
}
