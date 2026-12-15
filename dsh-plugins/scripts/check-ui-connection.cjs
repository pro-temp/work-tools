// Shared by the isolated Host checks. No HTTP listener, profile credentials or real logins.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { registerHooks } = require('node:module');

async function mountWindow(root, runtime) {
  const connection = runtime('@deepseek-ai/dsh-client-connection');
  if (!connection.ConnectionAuthentication) {
    // DSH 0.2 used a single browser Peer. No credential exchange occurs in this fixture.
    await root.plugin(ctx => { new connection.HostConnectionService(ctx, ['127.0.0.1'], {}); });
    return root.connection.browserPeer;
  }
  await root.plugin(connection, { trustedHosts: ['127.0.0.1'] });
  const secret = randomBytes(32).toString('base64url');
  await root.plugin(runtime('@deepseek-ai/dsh-host-authentication-desktop'), { readSecret: () => secret });
  const result = root.connection.authentication.authenticate({
    headers: { cookie: 'dsh-desktop-session=' + secret },
  });
  assert.ok(result.peer, 'The official Desktop provider must admit the synthetic window.');
  assert.notEqual(result.peer.id, root.connection.browserPeer.id);
  return result.peer;
}

// Stand in for DSH peer resolution only in tests without PluginPackages.
function resolveAuthPeers(root, runtime) {
  if (!runtime('@deepseek-ai/dsh-client-connection').ConnectionAuthentication) return;
  const names = ['@deepseek-ai/dsh-host-authentication-desktop', '@deepseek-ai/dsh-host-authentication-token'];
  const providers = new Map(names.map(name => [name, runtime.resolve(name)]));
  const hook = registerHooks({ resolve(name, context, next) {
    return next(providers.has(name) ? providers.get(name) : name, context);
  } });
  root.effect(() => () => hook.deregister(), 'Host check: release authentication peer resolver');
}

module.exports = { mountWindow, resolveAuthPeers };
