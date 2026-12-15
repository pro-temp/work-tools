import { ConverterError, isAbortError } from './providers.mjs';

const MODES = ['reference', 'live'];
const PROVIDER = { reference: 'frankfurter', live: 'twelve-data' };
const RESOLVED_MODE = { frankfurter: 'reference', 'twelve-data': 'live' };
const TTL = { frankfurter: 15 * 60_000, 'twelve-data': 60_000 };
const CODE = /^[A-Z]{3}$/;
const ACTIONS = {
  settings: [], setMode: ['mode'], saveKey: ['key'], deleteKey: [],
  cached: ['currencies', 'mode'], quote: ['currencies', 'mode', 'refresh'],
};

const invalid = message => new ConverterError('invalid-request', message);

// RPC parameters are untrusted: exact keys, then each field's contract.
export function validateRequest(action, params) {
  if (!Object.hasOwn(ACTIONS, action)) throw invalid('Unsupported request');
  if (params === null || typeof params !== 'object' || Array.isArray(params)) throw invalid('Invalid request parameters');
  const keys = ACTIONS[action];
  if (Object.keys(params).some(key => !keys.includes(key)) || keys.some(key => !Object.hasOwn(params, key))) throw invalid('Unexpected request parameters');
  if (keys.includes('mode') && !MODES.includes(params.mode)) throw invalid('Invalid rate mode');
  // A chain is the source, up to six intermediates and the target.
  if (keys.includes('currencies') && (!Array.isArray(params.currencies) || params.currencies.length < 2 || params.currencies.length > 8
    || !params.currencies.every(code => typeof code === 'string' && CODE.test(code)))) throw invalid('Invalid currency chain');
  if (keys.includes('refresh') && typeof params.refresh !== 'boolean') throw invalid('Invalid refresh flag');
  if (keys.includes('key') && (typeof params.key !== 'string' || params.key.trim().length < 8 || params.key.trim().length > 256)) throw invalid('Invalid API key');
}

// Per-record storage keys allow only [A-Za-z0-9_-].
const cacheKey = (provider, currencies) => `${provider}-${currencies.join('-')}`;
const reasonOf = error => ({ code: error instanceof ConverterError ? error.code : 'failed', message: error.message });

export class CurrencyConverterService {
  constructor({ frankfurter, twelveData, store, keys, now = Date.now }) {
    this.providers = { frankfurter, 'twelve-data': twelveData };
    this.twelveData = twelveData;
    this.store = store;
    this.keys = keys;
    this.now = now;
    this.abort = new AbortController();
    this.inflight = new Set();
    this.closed = false;
  }

  call(action, params, signal) {
    validateRequest(action, params);
    if (this.closed) throw new ConverterError('closing', 'Currency converter is closing');
    const work = this[action](params, AbortSignal.any([signal, this.abort.signal]));
    this.inflight.add(work);
    work.then(() => this.inflight.delete(work), () => this.inflight.delete(work));
    return work;
  }

  async settings() {
    const hasKey = await this.keys.configured();
    return { mode: hasKey ? this.store.mode() : 'reference', hasKey };
  }

  async setMode({ mode }) {
    if (mode === 'live' && !(await this.keys.configured())) throw new ConverterError('missing-key', 'Configure a Twelve Data API key first');
    await this.store.setMode(mode);
    return this.settings();
  }

  // A key is stored only after Twelve Data accepts it.
  async saveKey({ key }, signal) {
    const trimmed = key.trim();
    const validation = await this.twelveData.validateKey(trimmed, signal);
    if (validation.valid) await this.keys.save(trimmed);
    return { validation, settings: await this.settings() };
  }

  async deleteKey() {
    await this.keys.remove();
    await this.store.setMode('reference');
    return this.settings();
  }

  // The stored snapshot for an instant preview; it never waits for a provider.
  async cached({ currencies, mode }) {
    const provider = PROVIDER[mode];
    const entry = this.store.rates(cacheKey(provider, currencies));
    if (entry === undefined) return null;
    const age = this.now() - Date.parse(entry.savedAt);
    return this.snapshot(currencies, mode, provider, { quotes: entry.quotes, cached: true, stale: age < 0 || age >= TTL[provider] });
  }

  // One result never mixes providers: a failed live chain uses its own complete cache, otherwise falls back whole to Frankfurter.
  async quote({ currencies, mode, refresh }, signal) {
    const provider = PROVIDER[mode];
    try {
      return this.snapshot(currencies, mode, provider, await this.load(provider, currencies, refresh, signal));
    } catch (error) {
      if (isAbortError(error) || mode === 'reference') throw error;
      return this.snapshot(currencies, mode, 'frankfurter', await this.load('frankfurter', currencies, refresh, signal), reasonOf(error));
    }
  }

  async load(providerId, currencies, refresh, signal) {
    const key = cacheKey(providerId, currencies);
    const cached = this.store.rates(key);
    const age = cached === undefined ? Infinity : this.now() - Date.parse(cached.savedAt);
    if (!refresh && age >= 0 && age < TTL[providerId]) return { quotes: cached.quotes, cached: true, stale: false };
    try {
      const pairs = new Map();
      for (let index = 1; index < currencies.length; index += 1) {
        const base = currencies[index - 1];
        const quote = currencies[index];
        if (base !== quote) pairs.set(`${base}/${quote}`, { base, quote });
      }
      const fetched = new Map((await this.providers[providerId].quotePairs([...pairs.values()], signal)).map(rate => [`${rate.base}/${rate.quote}`, rate]));
      const quotes = currencies.slice(1).map((quote, index) => {
        const base = currencies[index];
        // Adjacent identical currencies use an identity rate and spend no API credit.
        if (base === quote) return { base, quote, rate: '1', asOf: new Date(this.now()).toISOString() };
        return fetched.get(`${base}/${quote}`);
      });
      await this.store.saveRates(key, { quotes, savedAt: new Date(this.now()).toISOString() });
      return { quotes, cached: false, stale: false };
    } catch (error) {
      if (isAbortError(error) || cached === undefined) throw error;
      return { quotes: cached.quotes, cached: true, stale: true, failure: reasonOf(error) };
    }
  }

  snapshot(currencies, requestedMode, provider, set, fallback) {
    const resolvedMode = RESOLVED_MODE[provider];
    return {
      currencies, requestedMode, resolvedMode, provider,
      legs: set.quotes,
      // The oldest leg dates the whole chain.
      asOf: set.quotes.map(quote => quote.asOf).sort()[0],
      freshness: set.stale ? `cached-${resolvedMode}` : resolvedMode,
      cached: set.cached,
      fallback: fallback ?? set.failure ?? null,
    };
  }

  async close() {
    this.closed = true;
    this.abort.abort();
    await Promise.allSettled(this.inflight);
  }
}
