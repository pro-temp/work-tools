// Runs inside the installed DSH Node runtime with the real Typert gateway, connection, storage-domain and local
// credentials services. Storage and credentials live in a unique temporary directory, never in $DSH_HOME, and every
// rate request is answered by a synthetic fetch, so the check needs no network and no real API key.
const assert = require('node:assert/strict');
const { mountWindow, resolveAuthPeers } = require('./check-ui-connection.cjs');
const { existsSync, mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { createRequire, registerHooks } = require('node:module');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { pathToFileURL } = require('node:url');

const KEY = 'synthetic-test-key-0001';
const RATES = { 'JPY/USD': 0.0064, 'USD/CNY': 7.1, 'JPY/CNY': 0.0455, 'JPY/GBP': 0.0051, 'GBP/CNY': 9.2 };

// Frankfurter answers every listed pair; Twelve Data accepts only KEY and fails every GBP pair with HTTP 523.
function syntheticFetch(seen) {
  return async (url, init = {}) => {
    const parsed = new URL(url);
    const auth = new Headers(init.headers).get('Authorization');
    seen.push({ url: parsed.href, auth });
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
    if (parsed.host === 'api.frankfurter.dev') {
      const [, , base, quote] = parsed.pathname.split('/').slice(1);
      return json({ date: '2026-11-18', base, quote, rate: RATES[`${base}/${quote}`] });
    }
    assert.equal(parsed.host, 'api.twelvedata.com');
    if (auth !== `apikey ${KEY}`) return json({ code: 401, status: 'error', message: 'Invalid API key' }, 401);
    if (parsed.pathname === '/api_usage') return json({ current_usage: 1, daily_usage: 5, plan_daily_limit: 800 });
    const symbol = parsed.searchParams.get('symbol');
    if (symbol.includes('GBP')) return new Response('<html>Origin is unreachable</html>', { status: 523 });
    return json({ symbol, rate: RATES[symbol] * 1.01, timestamp: 1795000000 });
  };
}

async function main() {
  const runtime = createRequire(join(process.argv[2], 'package.json'));
  // Stands in for the profile's peer resolution, for the plugin's own imports only.
  const pluginDir = pathToFileURL(resolve(__dirname, '../currency-converter')).href;
  const external = new Map(['@deepseek-ai/dsh-typert-protocol', '@deepseek-ai/dsh-credentials', '@deepseek-ai/dsh-storage-domain', 'zod'].map(name => [name, pathToFileURL(runtime.resolve(name)).href]));
  const hook = registerHooks({ resolve(specifier, context, next) {
    return next(external.has(specifier) && context.parentURL?.startsWith(pluginDir) ? external.get(specifier) : specifier, context);
  } });
  const { Context } = runtime('@deepseek-ai/cordis');
  const { TypertRegistry } = runtime('@deepseek-ai/dsh-typert-registry');
  const { RemoteAccessService } = runtime('@deepseek-ai/dsh-api-remote-access');
  const { TypertGatewayService } = runtime('@deepseek-ai/dsh-api-gateway');
  const { Peer } = runtime('@deepseek-ai/dsh-client-connection');
  const { Storage } = runtime('@deepseek-ai/dsh-storage');
  const storageJson = runtime('@deepseek-ai/dsh-storage-json');
  const storageDomain = runtime('@deepseek-ai/dsh-storage-domain');
  const { LocalCredentialProvider } = runtime('@deepseek-ai/dsh-credentials-local');
  const plugin = await import(pathToFileURL(resolve(__dirname, '../currency-converter/index.js')));
  const home = mkdtempSync(join(tmpdir(), 'dsh-currency-converter-check-'));
  const credentialsFile = join(home, '.credentials.yaml');
  const ratesDir = join(home, 'storages', 'currency_converter', 'rates');
  const seen = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = syntheticFetch(seen);
  const root = new Context();
  try {
    await root.plugin(TypertRegistry);
    await root.plugin(RemoteAccessService);
    await root.plugin(TypertGatewayService);
    resolveAuthPeers(root, runtime);
    const browser = await mountWindow(root, runtime);
    await root.plugin(Storage);
    await root.plugin(storageJson, { root: join(home, 'storages') });
    await root.plugin(storageDomain, { backend: 'json' });
    await root.plugin(LocalCredentialProvider, { path: credentialsFile, dshHome: home, watch: false });
    let fiber = root.plugin(plugin);
    await fiber;
    const invoke = (action, params, peer = browser) => root.typertGateway.invoke({ namespace: 'currencyConverter', method: 'request', args: { action, params }, peer });
    const chain = ['JPY', 'USD', 'CNY'];

    assert.deepEqual(await invoke('settings', {}), { mode: 'reference', hasKey: false });
    const reference = await invoke('quote', { currencies: chain, mode: 'reference', refresh: false });
    assert.deepEqual([reference.provider, reference.freshness, reference.cached, reference.asOf, reference.fallback], ['frankfurter', 'reference', false, '2026-11-18', null]);
    assert.deepEqual(reference.legs.map(leg => leg.rate), ['0.0064', '7.1']);
    assert.ok(existsSync(join(ratesDir, 'frankfurter-JPY-USD-CNY.json')), 'rate snapshot persisted per record');
    assert.equal((await invoke('cached', { currencies: chain, mode: 'reference' })).freshness, 'reference');

    // Boundary: owner-only, local browser peer only, exact parameters.
    await assert.rejects(invoke('settings', {}, new Peer(root, { principal: { kind: 'owner' } })), { code: 'currency-converter/ui-required' });
    await assert.rejects(invoke('settings', {}, new Peer(root, { principal: { kind: 'test-guest' } })), { code: 'remote-access/denied' });
    if (root.get('connection.authentication') !== undefined) {
      // DSH 0.3 gives each login a separate Peer. Exercise the Host binding without an HTTP server.
      const devices = await root.plugin(runtime('@deepseek-ai/dsh-device-hub').default, { browserProfileRecognition: false });
      const provider = await root.plugin(runtime('@deepseek-ai/dsh-host-authentication-token'), { logoutRealm: 'fixture' });
      const peer = provider.ctx.connection.createPeer({ principal: { kind: 'owner' } });
      await assert.rejects(invoke('settings', {}, root.connection.browserPeer), { code: 'currency-converter/ui-required' });
      await assert.rejects(invoke('settings', {}, peer), { code: 'currency-converter/ui-required' });
      root.deviceHub.bindLogin(peer, { id: crypto.randomUUID(), kind: 'browser', secure: false });
      assert.deepEqual(await invoke('settings', {}, peer), { mode: 'reference', hasKey: false });
      await devices.dispose();
      await assert.rejects(invoke('settings', {}, peer), { code: 'currency-converter/ui-required' });
      await provider.dispose();
    }
    await assert.rejects(root.currencyConverter.request('settings', {}), { code: 'currency-converter/owner-required' });
    await assert.rejects(invoke('quote', { currencies: chain, mode: 'reference' }), { code: 'currency-converter/invalid-request' });
    await assert.rejects(invoke('saveKey', { key: 'short' }), { code: 'currency-converter/invalid-request' });
    await assert.rejects(invoke('setMode', { mode: 'live' }), { code: 'currency-converter/missing-key', details: {} });

    // A rejected key is not stored; an accepted key goes to the credentials record, never back to the caller.
    const rejected = await invoke('saveKey', { key: 'wrong-test-key-0002' });
    assert.deepEqual(rejected, { validation: { valid: false, code: 'auth' }, settings: { mode: 'reference', hasKey: false } });
    assert.ok(!existsSync(credentialsFile) || !readFileSync(credentialsFile, 'utf8').includes('wrong-test-key'));
    const accepted = await invoke('saveKey', { key: `  ${KEY}  ` });
    assert.deepEqual(accepted, { validation: { valid: true, usage: { daily: 5, limit: 800 } }, settings: { mode: 'reference', hasKey: true } });
    assert.ok(!JSON.stringify(accepted).includes(KEY));
    const stored = readFileSync(credentialsFile, 'utf8');
    assert.ok(stored.includes('currency-converter/twelve-data') && stored.includes(KEY), 'key stored in the credentials record');
    assert.deepEqual(await root.credentials.readRecord('currency-converter/twelve-data'), { kind: 'api-key', key: KEY });

    assert.deepEqual(await invoke('setMode', { mode: 'live' }), { mode: 'live', hasKey: true });
    const live = await invoke('quote', { currencies: chain, mode: 'live', refresh: false });
    assert.deepEqual([live.provider, live.resolvedMode, live.freshness, live.fallback], ['twelve-data', 'live', 'live', null]);
    const liveCalls = seen.filter(call => call.url.includes('/exchange_rate'));
    assert.equal(liveCalls.length, 2);
    assert.ok(liveCalls.every(call => call.auth === `apikey ${KEY}` && !call.url.includes(KEY)), 'key only in the Authorization header');

    // A failing live chain without cache falls back whole to Frankfurter.
    const fallback = await invoke('quote', { currencies: ['JPY', 'GBP', 'CNY'], mode: 'live', refresh: false });
    assert.deepEqual([fallback.requestedMode, fallback.resolvedMode, fallback.provider, fallback.fallback.code], ['live', 'reference', 'frankfurter', 'upstream']);
    assert.deepEqual(fallback.legs.map(leg => leg.rate), ['0.0051', '9.2']);

    // Reload: the service unregisters, storage reopens without `already-open`, preferences and snapshots survive.
    const converter = root.currencyConverter.converter;
    await fiber.dispose();
    assert.equal(converter.closed, true);
    assert.equal(root.get('currencyConverter'), undefined);
    fiber = root.plugin(plugin);
    await fiber;
    assert.deepEqual(await invoke('settings', {}), { mode: 'live', hasKey: true });
    const persisted = await invoke('cached', { currencies: chain, mode: 'live' });
    assert.deepEqual([persisted.provider, persisted.cached], ['twelve-data', true]);

    assert.deepEqual(await invoke('deleteKey', {}), { mode: 'reference', hasKey: false });
    assert.ok(!readFileSync(credentialsFile, 'utf8').includes(KEY), 'key removed from the credentials file');
    assert.equal(await root.credentials.readRecord('currency-converter/twelve-data'), undefined);
    await fiber.dispose();
    console.log(JSON.stringify({ status: 'passed', host: process.versions.node, checks: ['RPC', 'local browser only', 'input validation', 'Frankfurter snapshot', 'per-record storage', 'credentials record', 'Authorization header only', 'live quote', 'whole-chain fallback', 'reload persistence', 'key removal', 'unload'] }));
  } finally {
    await root.fiber.dispose();
    globalThis.fetch = realFetch;
    hook.deregister();
    rmSync(home, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
