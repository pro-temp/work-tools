import { createRequire } from 'node:module';
import Schema from '@deepseek-ai/schemastery';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { TokenPulseService } from './service.mjs';

export const inject = ['connection', 'shell'];
export const Config = Schema.object({
  codexHome: Schema.string().default('').description('Codex home directory. Empty uses CODEX_HOME or the current user’s .codex directory.'),
});
const initializers = [];

const requireHost = createRequire(import.meta.url);

// DSH 0.3+ issues a Peer per login. Check the Host provider that owns the scope,
// never a caller-supplied label. Token API owners have no browser login binding.
function isWindowPeer(ctx, peer) {
  if (peer.signal.aborted) return false;
  // 0.4 uses a colon, 0.3 a dot. Only 0.2 uses the shared browser Peer.
  if (ctx.get('connection:authentication') === undefined && ctx.get('connection.authentication') === undefined) {
    return peer.id === ctx.connection.browserPeer.id;
  }
  const issuer = peer.ctx.fiber.parent.fiber.runtime;
  if (issuer === null) return false;
  if (issuer.name === 'host-authentication-desktop') {
    return issuer.callback === requireHost('@deepseek-ai/dsh-host-authentication-desktop').apply;
  }
  if (issuer.name !== 'host-authentication-token') return false;
  const devices = ctx.get('deviceHub');
  return devices !== undefined && devices.lookup(peer) !== undefined
    && issuer.callback === requireHost('@deepseek-ai/dsh-host-authentication-token').apply;
}

export class TokenBoardHost extends TypertRemoteService {
  constructor(ctx, config) {
    super(ctx, 'tokenBoard');
    this.ownerCtx = ctx;
    this.usage = new TokenPulseService(ctx, config);
    for (const initialize of initializers) initialize.call(this);
    ctx.effect(() => () => this.usage.close(), 'token-board: stop queries and settle work');
  }

  async request(action, params) {
    const invocation = this.ctx.invocation;
    if (invocation === undefined || invocation.peer.principal.kind !== 'owner') throw new RemoteError('token-board/owner-required', 'Use the authenticated DSH interface.', {});
    // Statistics and the ccusage upgrade are UI actions; a model or API peer cannot invoke them.
    if (!isWindowPeer(this.ownerCtx, invocation.peer)) throw new RemoteError('token-board/ui-required', 'Use the DSH browser or desktop window.', {});
    try { return await this.usage.call(action, params); }
    catch (error) { throw new RemoteError('token-board/query-failed', error.message, {}); }
  }
}

Remote(TokenBoardHost.prototype.request, { kind: 'method', name: 'request', static: false, private: false,
  addInitializer(initialize) { initializers.push(initialize); } });

export function apply(ctx, config) { new TokenBoardHost(ctx, config); }
