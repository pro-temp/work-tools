import assert from 'node:assert/strict';
import test from 'node:test';
import { ConverterError, TwelveDataProvider } from '../providers.mjs';
import { CurrencyConverterService, validateRequest } from '../service.mjs';

const NOW = Date.parse('2026-07-21T12:30:00.000Z');

function memoryStore(mode = 'reference') {
  const values = new Map();
  return {
    values,
    modeValue: mode,
    mode() { return this.modeValue; },
    async setMode(next) { this.modeValue = next; },
    rates: key => values.get(key),
    async saveRates(key, value) { values.set(key, value); },
  };
}

function memoryKeys(key) {
  return {
    key,
    async configured() { return this.key !== undefined; },
    async read() { return this.key; },
    async save(next) { this.key = next; },
    async remove() { this.key = undefined; },
  };
}

class StubProvider {
  calls = [];
  error = null;
  constructor(id, rates) { this.id = id; this.rates = rates; }
  async quotePairs(pairs) {
    this.calls.push(pairs.map(pair => `${pair.base}/${pair.quote}`));
    if (this.error !== null) throw this.error;
    const asOf = this.id === 'twelve-data' ? '2026-07-21T12:00:00.000Z' : '2026-07-21';
    return pairs.map(({ base, quote }) => ({ base, quote, rate: this.rates[`${base}/${quote}`] ?? '1', asOf }));
  }
}

function setup({ store = memoryStore(), keys = memoryKeys(), reference = {}, live = {}, twelveData } = {}) {
  const frankfurter = new StubProvider('frankfurter', reference);
  const stubLive = new StubProvider('twelve-data', live);
  const service = new CurrencyConverterService({ frankfurter, twelveData: twelveData ?? stubLive, store, keys, now: () => NOW });
  return { service, store, keys, frankfurter, live: stubLive, call: (action, params) => service.call(action, params, new AbortController().signal) };
}

const cachedSet = (rates, asOf, savedAt = '2026-07-20T00:00:00.000Z') => ({ savedAt, quotes: rates.map(([base, quote, rate]) => ({ base, quote, rate, asOf })) });

test('requests are validated once at the boundary', () => {
  validateRequest('settings', {});
  validateRequest('quote', { currencies: ['JPY', 'USD', 'CNY'], mode: 'live', refresh: false });
  validateRequest('saveKey', { key: '  12345678  ' });
  for (const [action, params] of [
    ['remove', {}], ['settings', null], ['settings', []], ['settings', { extra: 1 }],
    ['quote', { currencies: ['JPY', 'CNY'], mode: 'live' }], ['quote', { currencies: ['JPY'], mode: 'reference', refresh: false }],
    ['quote', { currencies: Array(9).fill('USD'), mode: 'reference', refresh: false }], ['quote', { currencies: ['jpy', 'CNY'], mode: 'reference', refresh: false }],
    ['quote', { currencies: ['JPY', 'CNY'], mode: 'spot', refresh: false }], ['quote', { currencies: ['JPY', 'CNY'], mode: 'reference', refresh: 'yes' }],
    ['saveKey', { key: '  short  ' }], ['saveKey', { key: 'x'.repeat(257) }], ['setMode', { mode: 'turbo' }],
  ]) assert.throws(() => validateRequest(action, params), { code: 'invalid-request' }, `${action} ${JSON.stringify(params)}`);
});

test('a failed live chain discards its partial quotes after HTTP 523', async t => {
  for (const hasCache of [false, true]) {
    const store = memoryStore();
    const cached = cachedSet([['JPY', 'USD', '0.006'], ['USD', 'CNY', '6.9']], '2026-07-20T00:00:00.000Z');
    if (hasCache) store.values.set('twelve-data-JPY-USD-CNY', cached);
    const fetch = t.mock.method(globalThis, 'fetch', async url => (new URL(url).searchParams.get('symbol') === 'JPY/USD'
      ? new Response(JSON.stringify({ symbol: 'JPY/USD', rate: 0.009, timestamp: 1784636700 }))
      : new Response('<html>Origin is unreachable</html>', { status: 523 })));
    const { call, frankfurter } = setup({ store, reference: { 'JPY/USD': '0.007', 'USD/CNY': '7' }, twelveData: new TwelveDataProvider(async () => 'test-key', 'https://twelve.example') });
    const result = await call('quote', { currencies: ['JPY', 'USD', 'CNY'], mode: 'live', refresh: true });
    assert.deepEqual(result.fallback, { code: 'upstream', message: 'HTTP 523' });
    assert.equal(result.provider, hasCache ? 'twelve-data' : 'frankfurter');
    assert.equal(result.freshness, hasCache ? 'cached-live' : 'reference');
    assert.deepEqual(result.legs.map(leg => leg.rate), hasCache ? ['0.006', '6.9'] : ['0.007', '7']);
    assert.deepEqual(store.values.get('twelve-data-JPY-USD-CNY'), hasCache ? cached : undefined);
    assert.equal(frankfurter.calls.length, hasCache ? 0 : 1);
    assert.equal(fetch.mock.callCount(), 3);
    fetch.mock.restore();
  }
});

test('fresh route rates are reused until refresh or expiry', async () => {
  const { call, frankfurter } = setup({ reference: { 'CNY/JPY': '24' } });
  const params = { currencies: ['CNY', 'JPY'], mode: 'reference', refresh: false };
  const first = await call('quote', params);
  const second = await call('quote', params);
  assert.deepEqual([first.cached, second.cached, second.legs[0].rate, second.freshness], [false, true, '24', 'reference']);
  assert.equal(frankfurter.calls.length, 1);
  await call('quote', { ...params, refresh: true });
  assert.equal(frankfurter.calls.length, 2);
});

test('the cached preview returns a stored chain without contacting a provider', async () => {
  const store = memoryStore();
  store.values.set('frankfurter-CNY-JPY', cachedSet([['CNY', 'JPY', '23.8']], '2026-07-20'));
  const { call, frankfurter } = setup({ store });
  const preview = await call('cached', { currencies: ['CNY', 'JPY'], mode: 'reference' });
  assert.deepEqual([preview.freshness, preview.cached, preview.legs[0].rate, preview.asOf, preview.fallback], ['cached-reference', true, '23.8', '2026-07-20', null]);
  assert.equal(await call('cached', { currencies: ['CNY', 'USD'], mode: 'reference' }), null);
  store.values.set('frankfurter-CNY-USD', cachedSet([['CNY', 'USD', '0.14']], '2026-07-21', new Date(NOW - 60_000).toISOString()));
  assert.equal((await call('cached', { currencies: ['CNY', 'USD'], mode: 'reference' })).freshness, 'reference');
  assert.equal(frankfurter.calls.length, 0);
});

test('a live chain without cache falls back whole to Frankfurter', async () => {
  const { call, live } = setup({ keys: memoryKeys('k'.repeat(8)), reference: { 'CNY/USD': '0.14', 'USD/JPY': '160' } });
  live.error = new ConverterError('auth', 'Unauthorized', 401);
  const result = await call('quote', { currencies: ['CNY', 'USD', 'JPY'], mode: 'live', refresh: false });
  assert.deepEqual([result.requestedMode, result.resolvedMode, result.provider], ['live', 'reference', 'frankfurter']);
  assert.deepEqual(result.legs.map(leg => [leg.rate, leg.asOf]), [['0.14', '2026-07-21'], ['160', '2026-07-21']]);
  assert.equal(result.fallback.code, 'auth');
});

test('a complete stale live snapshot wins over the reference fallback', async () => {
  const store = memoryStore();
  store.values.set('twelve-data-CNY-JPY', cachedSet([['CNY', 'JPY', '23.8']], '2026-07-20T09:00:00.000Z'));
  const { call, live, frankfurter } = setup({ store });
  live.error = new ConverterError('network', 'Offline');
  const result = await call('quote', { currencies: ['CNY', 'JPY'], mode: 'live', refresh: false });
  assert.deepEqual([result.provider, result.freshness, result.legs[0].rate, result.fallback.code], ['twelve-data', 'cached-live', '23.8', 'network']);
  assert.equal(frankfurter.calls.length, 0);
});

test('adjacent identical currencies use an identity rate without a request', async () => {
  const { call, frankfurter } = setup({ reference: { 'CNY/JPY': '24' } });
  const result = await call('quote', { currencies: ['CNY', 'CNY', 'JPY', 'JPY'], mode: 'reference', refresh: false });
  assert.deepEqual(result.legs.map(leg => leg.rate), ['1', '24', '1']);
  assert.deepEqual(frankfurter.calls, [['CNY/JPY']]);
  assert.equal(result.asOf, '2026-07-21', 'the oldest leg dates the chain');
});

test('a cancelled live quote neither falls back nor uses its cache', async () => {
  const { service, live, frankfurter } = setup({ keys: memoryKeys('k'.repeat(8)) });
  live.error = new ConverterError('aborted', 'Request aborted');
  await assert.rejects(service.call('quote', { currencies: ['CNY', 'JPY'], mode: 'live', refresh: false }, new AbortController().signal), { code: 'aborted' });
  assert.equal(frankfurter.calls.length, 0);
});

test('live mode requires a key, and only a validated key is stored', async () => {
  const twelveData = { verdict: { valid: false, code: 'auth' }, seen: [], async validateKey(key) { this.seen.push(key); return this.verdict; } };
  const store = memoryStore('live');
  const { call, keys } = setup({ store, twelveData });
  assert.deepEqual(await call('settings', {}), { mode: 'reference', hasKey: false }, 'a stored live mode needs a key');
  await assert.rejects(call('setMode', { mode: 'live' }), { code: 'missing-key' });
  assert.deepEqual(await call('saveKey', { key: '  candidate-key  ' }), { validation: { valid: false, code: 'auth' }, settings: { mode: 'reference', hasKey: false } });
  assert.equal(keys.key, undefined);
  twelveData.verdict = { valid: true, usage: { daily: 3, limit: 800 } };
  assert.deepEqual(await call('saveKey', { key: '  candidate-key  ' }), { validation: twelveData.verdict, settings: { mode: 'live', hasKey: true } });
  assert.deepEqual([keys.key, twelveData.seen], ['candidate-key', ['candidate-key', 'candidate-key']]);
  assert.deepEqual(await call('setMode', { mode: 'reference' }), { mode: 'reference', hasKey: true });
  assert.deepEqual(await call('setMode', { mode: 'live' }), { mode: 'live', hasKey: true });
  assert.deepEqual(await call('deleteKey', {}), { mode: 'reference', hasKey: false });
  assert.deepEqual([keys.key, store.modeValue], [undefined, 'reference']);
});

test('closing refuses new requests, aborts work in flight and waits for it', async () => {
  const { service, frankfurter } = setup();
  let observed;
  frankfurter.quotePairs = (_pairs, signal) => new Promise((_resolve, reject) => {
    observed = signal;
    signal.addEventListener('abort', () => reject(new ConverterError('aborted', 'Request aborted')), { once: true });
  });
  const work = service.call('quote', { currencies: ['CNY', 'JPY'], mode: 'reference', refresh: false }, new AbortController().signal);
  await new Promise(resolve => setImmediate(resolve));
  await service.close();
  assert.equal(observed.aborted, true);
  await assert.rejects(work, { code: 'aborted' });
  assert.equal(service.inflight.size, 0);
  assert.throws(() => service.call('settings', {}, new AbortController().signal), { code: 'closing' });
});
