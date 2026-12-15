// Rate providers and their JSON transport. Only the Host runs this module; the Client never contacts a rate service.
import { setTimeout as delay } from 'node:timers/promises';

export class ConverterError extends Error {
  constructor(code, message, status, options) {
    super(message, options);
    this.name = 'ConverterError';
    this.code = code;
    this.status = status;
  }
}

export const isAbortError = error => error instanceof Error && (error.name === 'AbortError' || (error instanceof ConverterError && error.code === 'aborted'));

const aborted = cause => new ConverterError('aborted', 'Request aborted', undefined, { cause });
const statusCode = status => (status === 401 || status === 403 ? 'auth' : status === 429 ? 'rate-limit' : 'upstream');

// Network failures, timeouts and 5xx responses are retried; the caller's signal ends the request without a retry.
export async function fetchJson(url, init, { signal, timeoutMs = 8_000, retries = 1 }) {
  for (let attempt = 0; ; attempt += 1) {
    if (signal.aborted) throw aborted(signal.reason);
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.any([signal, timeout]) });
      const text = await response.text();
      let body = null;
      try {
        body = text === '' ? null : JSON.parse(text);
      } catch (error) {
        // Error responses may be HTML; keep their status for classification and retries.
        if (response.ok) throw new ConverterError('parse', 'Invalid JSON response', response.status, { cause: error });
      }
      if (response.ok) return body;
      throw new ConverterError(statusCode(response.status), typeof body?.message === 'string' ? body.message : `HTTP ${response.status}`, response.status);
    } catch (error) {
      if (signal.aborted) throw aborted(error);
      const failure = timeout.aborted ? new ConverterError('network', 'Request timed out', undefined, { cause: error })
        : error instanceof ConverterError ? error : new ConverterError('network', 'Network request failed', undefined, { cause: error });
      const retryable = failure.code === 'network' || (failure.code === 'upstream' && failure.status >= 500);
      if (!retryable || attempt >= retries) throw failure;
    }
    try { await delay(250 * (attempt + 1), undefined, { signal }); }
    catch (error) { throw aborted(error); }
  }
}

// Mirrors the upstream coercion: numeric strings are accepted, anything non-positive or non-finite is not.
function positive(value) {
  const number = typeof value === 'number' || typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

export class FrankfurterProvider {
  id = 'frankfurter';

  constructor(baseUrl = 'https://api.frankfurter.dev/v2') {
    this.baseUrl = baseUrl;
  }

  // Currency codes are validated as three capital letters before they reach a URL.
  quotePairs(pairs, signal) {
    return Promise.all(pairs.map(async ({ base, quote }) => {
      const payload = await fetchJson(`${this.baseUrl}/rate/${base}/${quote}`, {}, { signal });
      const rate = positive(payload?.rate);
      if (payload?.base !== base || payload.quote !== quote || typeof payload.date !== 'string' || payload.date === '' || rate === undefined) {
        throw new ConverterError('parse', `Invalid Frankfurter response for ${base}/${quote}`);
      }
      return { base, quote, rate: String(rate), asOf: payload.date };
    }));
  }
}

export class TwelveDataProvider {
  id = 'twelve-data';

  constructor(getKey, baseUrl = 'https://api.twelvedata.com') {
    this.getKey = getKey;
    this.baseUrl = baseUrl;
  }

  async quotePairs(pairs, signal) {
    // A chain of identity legs needs no request and therefore no key.
    if (pairs.length === 0) return [];
    const key = await this.getKey();
    if (key === undefined) throw new ConverterError('missing-key', 'Twelve Data API key is not configured');
    const batch = new AbortController();
    const batchSignal = AbortSignal.any([signal, batch.signal]);
    const requests = pairs.map(async pair => {
      const symbol = `${pair.base}/${pair.quote}`;
      const payload = await this.get(`/exchange_rate?symbol=${encodeURIComponent(symbol)}`, key, batchSignal, 1, pair);
      const rate = positive(payload?.rate);
      const timestamp = positive(payload?.timestamp);
      if (payload?.symbol !== symbol || rate === undefined || timestamp === undefined) throw new ConverterError('parse', `Invalid Twelve Data response for ${symbol}`);
      return { base: pair.base, quote: pair.quote, rate: String(rate), asOf: new Date(timestamp * 1000).toISOString() };
    });
    try {
      return await Promise.all(requests);
    } catch (error) {
      batch.abort();
      await Promise.allSettled(requests);
      throw error;
    }
  }

  async validateKey(key, signal) {
    try {
      const payload = await this.get('/api_usage', key, signal, 0);
      if (payload === null || typeof payload !== 'object') throw new ConverterError('parse', 'Invalid API usage response');
      const count = value => (Number.isFinite(Number(value)) ? Number(value) : undefined);
      return { valid: true, usage: { daily: count(payload.daily_usage), limit: count(payload.plan_daily_limit) } };
    } catch (error) {
      if (error instanceof ConverterError && (error.code === 'auth' || error.code === 'rate-limit')) return { valid: false, code: error.code };
      throw error;
    }
  }

  // The key travels only in the Authorization header, never in the URL or a body.
  // Twelve Data also reports failures as HTTP 200 with a `code` field; both forms map to the same errors.
  async get(path, key, signal, retries, pair) {
    let payload;
    try {
      payload = await fetchJson(`${this.baseUrl}${path}`, { headers: { Authorization: `apikey ${key}` } }, { signal, retries });
    } catch (error) {
      if (error instanceof ConverterError && (error.status === 400 || error.status === 404)) throw apiError(error.status, error.message, pair);
      throw error;
    }
    if (payload !== null && typeof payload === 'object' && payload.code !== undefined) {
      throw apiError(Number(payload.code), typeof payload.message === 'string' ? payload.message : undefined, pair);
    }
    return payload;
  }
}

function apiError(code, message, pair) {
  if (code === 401 || code === 403) return new ConverterError('auth', message ?? 'Unauthorized', code);
  if (code === 429) return new ConverterError('rate-limit', message ?? 'Rate limit exceeded', code);
  // Shown to the user after a localized prefix, so it carries the pair and the provider's own reason.
  if ((code === 400 || code === 404) && pair !== undefined) return new ConverterError('unsupported-pair', `${pair.base}/${pair.quote}${message === undefined ? '' : `: ${message}`}`, code);
  return new ConverterError('upstream', message ?? `Twelve Data error ${code}`, code);
}
