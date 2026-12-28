import { createRequire } from 'node:module';
import { credentialKey } from '@deepseek-ai/dsh-credentials';
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { z } from 'zod';
import { ConverterError, FrankfurterProvider, TwelveDataProvider } from './providers.mjs';
import { CurrencyConverterService } from './service.mjs';

export const inject = ['connection', 'credentials', 'storageDomain'];

const TWELVE_DATA_KEY = credentialKey('currency-converter', 'twelve-data');
const code = z.string().regex(/^[A-Z]{3}$/);

// Preferences and rate snapshots under $DSH_HOME/storages/currency_converter. Rate snapshots are disposable,
// so an unreadable one is moved aside instead of failing activation.
export const domain = defineDomain({
  name: 'currency_converter',
  version: 1,
  layout: 'per-record',
  invalidRecords: 'backup-and-skip',
  global: { schema: z.object({ mode: z.enum(['reference', 'live']) }), initial: { mode: 'reference' } },
  tables: {
    rates: domainTable(z.object({
      quotes: z.array(z.object({ base: code, quote: code, rate: z.string().min(1), asOf: z.string().min(1) })).min(1).max(7),
      savedAt: z.iso.datetime(),
    })),
  },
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

export class CurrencyConverterHost extends TypertRemoteService {
  constructor(ctx, converter) {
    super(ctx, 'currencyConverter');
    this.ownerCtx = ctx;
    this.converter = converter;
    for (const initialize of initializers) initialize.call(this);
  }

  async request(action, params) {
    const invocation = this.ctx.invocation;
    if (invocation === undefined || invocation.peer.principal.kind !== 'owner') throw new RemoteError('currency-converter/owner-required', 'Use the authenticated DSH interface.', {});
    // Key management and quotes are UI actions; a model or API peer cannot invoke them.
    if (!isWindowPeer(this.ownerCtx, invocation.peer)) throw new RemoteError('currency-converter/ui-required', 'Use the DSH browser or desktop window.', {});
    try { return await this.converter.call(action, params, invocation.signal); }
    catch (error) { throw new RemoteError(`currency-converter/${error instanceof ConverterError ? error.code : 'failed'}`, error.message, {}); }
  }
}

Remote(CurrencyConverterHost.prototype.request, { kind: 'method', name: 'request', static: false, private: false,
  addInitializer(initialize) { initializers.push(initialize); } });

export async function apply(ctx) {
  const storage = await ctx.storageDomain.open(domain);
  const rates = storage.table('rates');
  // The key stays in the Host: it is read per request and never returned to the page.
  const keys = {
    configured: async () => (await ctx.credentials.describeRecord(TWELVE_DATA_KEY)).configured,
    read: async () => {
      const record = await ctx.credentials.readRecord(TWELVE_DATA_KEY);
      return record?.kind === 'api-key' ? record.key : undefined;
    },
    save: key => ctx.credentials.modifyRecord(TWELVE_DATA_KEY, async () => ({ kind: 'api-key', key })),
    remove: () => ctx.credentials.deleteRecord(TWELVE_DATA_KEY),
  };
  const converter = new CurrencyConverterService({
    frankfurter: new FrankfurterProvider(),
    twelveData: new TwelveDataProvider(keys.read),
    keys,
    store: {
      mode: () => storage.global.get().mode,
      setMode: mode => storage.global.set({ mode }),
      rates: key => rates.get(key),
      saveRates: (key, value) => rates.put(key, value),
    },
  });
  new CurrencyConverterHost(ctx, converter);
  ctx.effect(() => () => converter.close().finally(() => storage.close()), 'currency-converter: settle requests, then close storage');
}
