import { createRequire } from 'node:module';
import Schema from '@deepseek-ai/schemastery';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { PortMonitorService, subprocessRunner } from './service.mjs';

export const inject = ['connection', 'subprocess'];
export const Config = Schema.object({
  refreshSeconds: Schema.number().min(3).max(60).default(5).description('Refresh interval while the panel is open, in seconds.'),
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

export class PortMonitorHost extends TypertRemoteService {
  constructor(ctx, config) {
    super(ctx, 'portMonitor');
    this.ownerCtx = ctx;
    // DSH's own web server listens in the Host or its parent; ending either closes DSH.
    this.monitor = new PortMonitorService(subprocessRunner(ctx.subprocess), { hostPids: new Set([process.pid, process.ppid]), refreshSeconds: config.refreshSeconds });
    for (const initialize of initializers) initialize.call(this);
    ctx.effect(() => () => this.monitor.close(), 'port-monitor: abort scans and settle kills');
  }

  async request(action, params) {
    const invocation = this.ctx.invocation;
    if (invocation === undefined || invocation.peer.principal.kind !== 'owner') throw new RemoteError('port-monitor/owner-required', 'Use the authenticated DSH interface.', {});
    // Ending processes stays a manual action in the local window; model, API and remote-host peers cannot request it.
    const connection = this.ownerCtx.connection;
    if (!isWindowPeer(this.ownerCtx, invocation.peer) || connection.allowsRemoteAuthorities) throw new RemoteError('port-monitor/ui-required', 'Use the local DSH window.', {});
    try { return await this.monitor.call(action, params); }
    catch (error) { throw new RemoteError('port-monitor/request-failed', error.message, {}); }
  }
}

Remote(PortMonitorHost.prototype.request, { kind: 'method', name: 'request', static: false, private: false,
  addInitializer(initialize) { initializers.push(initialize); } });

export function apply(ctx, config) { new PortMonitorHost(ctx, config); }
