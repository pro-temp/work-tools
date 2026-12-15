import assert from 'node:assert/strict';
import test from 'node:test';
import { FrankfurterProvider, TwelveDataProvider, fetchJson } from '../providers.mjs';

const SECRET = 'secret-api-key-value';
const signal = () => new AbortController().signal;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const html = status => new Response('<html>Origin is unreachable</html>', { status, headers: { 'Content-Type': 'text/html' } });
const twelve = (key = SECRET) => new TwelveDataProvider(async () => key, 'https://twelve.example');

test('fetchJson classifies HTML error pages by status and retries only 5xx', async t => {
  for (const [status, code, calls] of [[523, 'upstream', 2], [401, 'auth', 1], [403, 'auth', 1], [429, 'rate-limit', 1], [400, 'upstream', 1]]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => html(status));
    await assert.rejects(fetchJson('https://rates.example', {}, { signal: signal() }), { code, status, message: `HTTP ${status}` });
    assert.equal(fetch.mock.callCount(), calls, `HTTP ${status}`);
    fetch.mock.restore();
  }
});

test('fetchJson recovers when an HTML 523 is followed by valid JSON', async t => {
  const responses = [html(523), json({ rate: 0.04367 })];
  const fetch = t.mock.method(globalThis, 'fetch', async () => responses.shift());
  assert.deepEqual(await fetchJson('https://rates.example', {}, { signal: signal() }), { rate: 0.04367 });
  assert.equal(fetch.mock.callCount(), 2);
});

test('fetchJson rejects invalid JSON in a successful response without retrying', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('<html>Unexpected</html>', { status: 200 }));
  await assert.rejects(fetchJson('https://rates.example', {}, { signal: signal() }), { code: 'parse', status: 200 });
  assert.equal(fetch.mock.callCount(), 1);
});

// A pending request keeps Node alive. AbortSignal.timeout() alone does not.
const slowResponse = (_url, { signal }) => new Promise((resolve, reject) => {
  const reply = setTimeout(() => resolve(json({ ok: false })), 1_000);
  signal.addEventListener('abort', () => {
    clearTimeout(reply);
    reject(signal.reason);
  }, { once: true });
});

test('fetchJson retries once after its own timeout', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', (url, init) => (++calls === 2 ? Promise.resolve(json({ ok: true })) : slowResponse(url, init)));
  assert.deepEqual(await fetchJson('https://rates.example', {}, { signal: signal(), timeoutMs: 5, retries: 1 }), { ok: true });
  assert.equal(calls, 2);
});

test('fetchJson does not retry a request its caller cancelled', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', slowResponse);
  const controller = new AbortController();
  const request = fetchJson('https://rates.example', {}, { signal: controller.signal, timeoutMs: 5_000, retries: 1 });
  controller.abort();
  await assert.rejects(request, { code: 'aborted' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('Frankfurter v2 pair responses are parsed and checked against the requested pair', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => json(url.endsWith('/CNY/JPY')
    ? { date: '2026-07-21', base: 'CNY', quote: 'JPY', rate: 24.021 }
    : { date: '2026-07-21', base: 'USD', quote: 'JPY', rate: 150 }));
  const provider = new FrankfurterProvider('https://rates.example/v2');
  assert.deepEqual(await provider.quotePairs([{ base: 'CNY', quote: 'JPY' }], signal()), [{ base: 'CNY', quote: 'JPY', rate: '24.021', asOf: '2026-07-21' }]);
  assert.equal(fetch.mock.calls[0].arguments[0], 'https://rates.example/v2/rate/CNY/JPY');
  assert.ok(fetch.mock.calls[0].arguments[1].signal instanceof AbortSignal);
  await assert.rejects(provider.quotePairs([{ base: 'EUR', quote: 'JPY' }], signal()), { code: 'parse' });
});

test('Twelve Data sends the key only in the Authorization header', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => json({ symbol: 'JPY/CNY', rate: 0.04367, timestamp: 1789000800 }));
  const quotes = await twelve().quotePairs([{ base: 'JPY', quote: 'CNY' }], signal());
  assert.deepEqual(quotes, [{ base: 'JPY', quote: 'CNY', rate: '0.04367', asOf: new Date(1789000800 * 1000).toISOString() }]);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://twelve.example/exchange_rate?symbol=JPY%2FCNY');
  assert.equal(init.body, undefined);
  assert.ok(!url.includes(SECRET));
  assert.equal(new Headers(init.headers).get('Authorization'), `apikey ${SECRET}`);
});

test('Twelve Data rate limits are reported without a retry', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => json({ code: 429, status: 'error', message: 'API credits exhausted' }, 429));
  await assert.rejects(twelve().quotePairs([{ base: 'USD', quote: 'JPY' }], signal()), { code: 'rate-limit' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('Twelve Data keeps route order when quotes finish out of order', async t => {
  let resolveFirst;
  t.mock.method(globalThis, 'fetch', url => (new URL(url).searchParams.get('symbol') === 'JPY/USD'
    ? new Promise(resolve => { resolveFirst = resolve; })
    : Promise.resolve(json({ symbol: 'USD/CNY', rate: 7, timestamp: 1789000800 }))));
  const pending = twelve().quotePairs([{ base: 'JPY', quote: 'USD' }, { base: 'USD', quote: 'CNY' }], signal());
  await new Promise(resolve => setImmediate(resolve));
  resolveFirst(json({ symbol: 'JPY/USD', rate: 0.006, timestamp: 1789000800 }));
  assert.deepEqual((await pending).map(({ base, quote, rate }) => [base, quote, rate]), [['JPY', 'USD', '0.006'], ['USD', 'CNY', '7']]);
});

test('a failed live leg cancels a sibling retry and preserves the original error', async t => {
  const caller = new AbortController();
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (new URL(url).searchParams.get('symbol') === 'USD/CNY') return html(503);
    // Let the USD/CNY request enter its retry delay first.
    await new Promise(resolve => setImmediate(resolve));
    return json({ message: 'Symbol not found' }, 400);
  });
  const pairs = [{ base: 'JPY', quote: 'USD' }, { base: 'USD', quote: 'CNY' }];
  await assert.rejects(twelve().quotePairs(pairs, caller.signal), { code: 'unsupported-pair', message: 'JPY/USD: Symbol not found' });
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(fetch.mock.calls[1].arguments[1].signal.aborted, true);
  assert.equal(caller.signal.aborted, false, 'the reference fallback can still use the caller signal');
});

test('Twelve Data rejects an unsupported pair returned with HTTP 200, 400 or 404', async t => {
  for (const status of [200, 400, 404]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => json({ code: status === 200 ? 400 : status, status: 'error', message: 'Symbol not found' }, status));
    await assert.rejects(twelve().quotePairs([{ base: 'AAA', quote: 'BBB' }], signal()), { code: 'unsupported-pair', message: 'AAA/BBB: Symbol not found' });
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }
});

test('Twelve Data error codes inside a successful HTTP response are classified', async t => {
  for (const [code, expected] of [[401, 'auth'], [403, 'auth'], [429, 'rate-limit'], [500, 'upstream']]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => json({ code, status: 'error', message: 'API error' }));
    await assert.rejects(twelve().quotePairs([{ base: 'JPY', quote: 'CNY' }], signal()), { code: expected });
    fetch.mock.restore();
  }
});

test('Twelve Data rejects invalid or mismatched quotes', async t => {
  for (const payload of [{ symbol: 'JPY/CNY', rate: 0, timestamp: 1789000800 }, { symbol: 'JPY/CNY', rate: 0.04367 }, { symbol: 'USD/CNY', rate: 7, timestamp: 1789000800 }, null]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => json(payload));
    await assert.rejects(twelve().quotePairs([{ base: 'JPY', quote: 'CNY' }], signal()), { code: 'parse' });
    fetch.mock.restore();
  }
});

test('Twelve Data needs neither a request nor a key for identity-only chains, and reports a missing key otherwise', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('unexpected request'));
  const keyless = new TwelveDataProvider(async () => undefined, 'https://twelve.example');
  assert.deepEqual(await keyless.quotePairs([], signal()), []);
  await assert.rejects(keyless.quotePairs([{ base: 'JPY', quote: 'CNY' }], signal()), { code: 'missing-key' });
  assert.equal(fetch.mock.callCount(), 0);
});

test('Twelve Data key validation reads usage and turns auth or quota failures into a verdict', async t => {
  let response = () => json({ current_usage: 1, daily_usage: 12, plan_daily_limit: 800 });
  const fetch = t.mock.method(globalThis, 'fetch', async () => response());
  const provider = twelve();
  assert.deepEqual(await provider.validateKey('candidate-key', signal()), { valid: true, usage: { daily: 12, limit: 800 } });
  assert.equal(fetch.mock.calls[0].arguments[0], 'https://twelve.example/api_usage');
  assert.equal(new Headers(fetch.mock.calls[0].arguments[1].headers).get('Authorization'), 'apikey candidate-key');
  response = () => json({ code: 401, status: 'error', message: 'Invalid key' }, 401);
  assert.deepEqual(await provider.validateKey('candidate-key', signal()), { valid: false, code: 'auth' });
  response = () => json({ code: 401, status: 'error', message: 'Invalid key' });
  assert.deepEqual(await provider.validateKey('candidate-key', signal()), { valid: false, code: 'auth' });
  response = () => json({ code: 429, status: 'error' }, 429);
  assert.deepEqual(await provider.validateKey('candidate-key', signal()), { valid: false, code: 'rate-limit' });
  const calls = fetch.mock.callCount();
  response = () => html(503);
  await assert.rejects(provider.validateKey('candidate-key', signal()), { code: 'upstream' });
  assert.equal(fetch.mock.callCount(), calls + 1, 'validation is not retried');
});
