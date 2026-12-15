// Load the browser bundle to exercise its calculations and store without a running DSH page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

let definition;
vm.runInNewContext(readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { AbortController, window: { __ModuleLoader__: { load(entry) { definition = entry; } } } });
const plugin = definition.factory(name => {
  assert.equal(name, 'react');
  return { createElement() {} };
});
const { calc } = plugin;
const leg = (base, quote, rate) => ({ base, quote, rate, asOf: '2026-07-21' });

test('the client module registers under the package name with its runtime services', () => {
  assert.equal(definition.id, '@local/dsh-currency-converter');
  assert.deepEqual([...plugin.inject], ['slots', 'locale', 'connection']);
  assert.equal(typeof plugin.apply, 'function');
});

test('every leg multiplies exact values, never rounded display values', () => {
  const result = calc.calculateChain('100', [leg('CNY', 'USD', '0.13924'), leg('USD', 'JPY', '162.78089')]);
  assert.equal(result.finalAmount, '2266.56111236');
  assert.equal(result.effectiveRate, '22.6656111236');
  assert.equal(result.legs[1].inputAmount, '13.924');
  assert.equal(calc.calculateChain('0.1', [leg('A', 'B', '3')]).finalAmount, '0.3');
});

test('zero and very large amounts stay exact', () => {
  assert.equal(calc.calculateChain('0', [leg('CNY', 'JPY', '24')]).finalAmount, '0');
  assert.equal(calc.calculateChain('0', [leg('CNY', 'JPY', '24.021')]).finalAmount, '0');
  assert.equal(calc.calculateChain('999999999999999999.99', [leg('CNY', 'JPY', '24.021')]).finalAmount, '24020999999999999999.75979');
});

test('an integer multiplier applies before the first rate', () => {
  const result = calc.calculateChain('9500', [leg('JPY', 'CNY', '0.04163024')], '3');
  assert.deepEqual([result.sourceAmount, result.legs[0].inputAmount, result.finalAmount, result.effectiveRate], ['28500', '28500', '1186.46184', '0.04163024']);
  assert.equal(calc.calculateChain('.5', [], '7').sourceAmount, '3.5');
});

test('a full seven-leg chain multiplies every rate', () => {
  const rates = ['0.5', '2', '0.25', '4', '1.1', '0.9', '3'].map((rate, index) => leg(`C${index}`, `C${index + 1}`, rate));
  const result = calc.calculateChain('1', rates);
  assert.equal(result.legs.length, 7);
  assert.deepEqual([result.finalAmount, result.effectiveRate], ['2.97', '2.97']);
});

test('rates in exponent form from Number#toString are parsed exactly', () => {
  assert.equal(calc.calculateChain('1000000', [leg('A', 'B', '1e-7')]).finalAmount, '0.1');
  assert.equal(calc.calculateChain('1', [leg('A', 'B', '1.5e-7')]).finalAmount, '0.00000015');
  assert.equal(calc.calculateChain('2', [leg('A', 'B', '1e+21')]).finalAmount, '2000000000000000000000');
});

test('amounts must be non-negative decimals and multipliers positive integers', () => {
  for (const value of ['-1', '1e4', '', 'abc', '1.2.3']) assert.equal(calc.isValidAmount(value), false, value);
  for (const value of ['.5', '5.', '0', ' 12.5 ']) assert.equal(calc.isValidAmount(value), true, value);
  for (const value of ['1', '3', '120']) assert.equal(calc.isValidMultiplier(value), true, value);
  for (const value of ['0', '-1', '1.5', '', '01']) assert.equal(calc.isValidMultiplier(value), false, value);
});

test('amounts show at least two decimals, rounded half-up, without trailing zeros', () => {
  assert.equal(calc.formatAmount('123.456', 0), '123.46');
  assert.equal(calc.formatAmount('1000.5', 2), '1,000.5');
  assert.equal(calc.formatAmount('1.23456', 3), '1.235');
  assert.equal(calc.formatAmount('2.675', 2), '2.68');
  assert.equal(calc.formatAmount('0.125', 0), '0.13');
  assert.equal(calc.formatAmount('999.995', 2), '1,000');
  assert.equal(calc.formatAmount('1234567.891', 2), '1,234,567.89');
  assert.equal(calc.formatAmount('0', 2), '0');
});

test('rates show eight significant digits', () => {
  assert.equal(calc.formatRate('0.041630240206485991'), '0.04163024');
  assert.equal(calc.formatRate('162.780891234'), '162.78089');
  assert.equal(calc.formatRate('123456789012'), '123456790000');
  assert.equal(calc.formatRate('0.0000001234567891'), '0.00000012345679');
  assert.equal(calc.formatRate('99999999.5'), '100000000');
  assert.equal(calc.formatRate('1'), '1');
  assert.equal(calc.formatRate('1e-7'), '0.0000001');
});

test('reopening rechecks the saved route with the Host TTL and preserves the input', async () => {
  const quotes = [];
  const store = plugin.createStore(async (action, params) => {
    if (action === 'settings') return { mode: 'live', hasKey: true };
    if (action === 'cached') return null;
    assert.equal(action, 'quote');
    quotes.push(params);
    return { freshness: 'live' };
  });
  await store.start();
  store.reverse();
  store.setAmount('125');
  store.setMultiplier('3');
  assert.equal(quotes.length, 2);
  await store.start();
  assert.equal(quotes.length, 3);
  assert.deepEqual([...quotes[2].currencies], ['CNY', 'JPY']);
  assert.equal(quotes[2].mode, 'live');
  assert.equal(quotes[2].refresh, false);
  assert.deepEqual([store.get().amount, store.get().multiplier], ['125', '3']);
});

test('the header uses the freshness of the displayed snapshot, including stale cache', () => {
  for (const resolvedMode of ['reference', 'live']) {
    for (const freshness of [resolvedMode, `cached-${resolvedMode}`]) {
      assert.equal(plugin.quoteStatus({ loading: false, snapshot: { resolvedMode, freshness } }), freshness);
    }
  }
  assert.equal(plugin.quoteStatus({ loading: false, snapshot: null }), 'idle');
  assert.equal(plugin.quoteStatus({ loading: true, snapshot: { freshness: 'cached-live' } }), 'loading');
});

test('a failed settings read stays visible and refresh retries it before quoting', async () => {
  let reads = 0;
  const calls = [];
  const store = plugin.createStore(async (action, params) => {
    calls.push(action);
    if (action === 'settings') {
      if (++reads === 1) throw new Error('settings unavailable');
      return { mode: 'live', hasKey: true };
    }
    assert.equal(params.mode, 'live');
    assert.equal(params.refresh, true);
    return { freshness: 'live' };
  });
  await store.start();
  assert.deepEqual(calls, ['settings']);
  assert.equal(store.get().loading, false);
  assert.equal(store.get().settings, null);
  assert.equal(store.get().error.message, 'settings unavailable');
  await store.refresh();
  assert.deepEqual(calls, ['settings', 'settings', 'quote']);
  assert.equal(store.get().error, null);
  assert.equal(store.get().snapshot.freshness, 'live');
});

test('a mode change quotes only after persistence succeeds and can be retried', async () => {
  const modes = [];
  let write = Promise.withResolvers();
  const store = plugin.createStore(async (action, params) => {
    if (action === 'settings') return { mode: 'reference', hasKey: true };
    if (action === 'setMode') return write.promise;
    if (action === 'cached') return null;
    modes.push(params.mode);
    return { freshness: params.mode };
  });
  await store.start();
  store.setMode('live');
  assert.equal(store.get().savingMode, true);
  assert.equal(store.get().settings.mode, 'reference');
  write.reject(new Error('save failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.get().savingMode, false);
  assert.equal(store.get().settings.mode, 'reference');
  assert.equal(store.get().error.message, 'save failed');
  assert.deepEqual(modes, ['reference']);
  write = Promise.withResolvers();
  store.setMode('live');
  write.resolve({ mode: 'live', hasKey: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(modes, ['reference', 'live']);
  assert.equal(store.get().settings.mode, 'live');
  assert.equal(store.get().snapshot.freshness, 'live');
  assert.equal(store.get().error, null);
});
