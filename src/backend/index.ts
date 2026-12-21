import { Elysia } from 'elysia';
import type { BackendModule } from '@profitmaker/module-sdk';
import { newsTicker, type Brief } from '../shared';
import { BriefError, readBrief } from './brief';

type RequestNews = (url: URL, init: RequestInit) => Promise<Response>;
const MINUTE = 60_000;
const CACHE_TTL = 15 * MINUTE;
const MAX_ENTRIES = 100;

function remember<T>(entries: Map<string, T>, ticker: string, value: T) {
  entries.delete(ticker);
  if (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next().value;
    if (oldest) entries.delete(oldest);
  }
  entries.set(ticker, value);
}

function retrySeconds(res: Response) {
  const seconds = Number(res.headers.get('Retry-After'));
  return Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 86400) : 60;
}

function publicFailure(error: unknown) {
  return error instanceof BriefError
    ? error : new BriefError(502, 'Could not load news. Try again later.');
}

// Scope the caches and pauses to this module's server key. No per-user data enters them.
export function createRoutes(key: string | undefined, request: RequestNews = fetch, now = Date.now) {
  const cache = new Map<string, { at: number; value: Brief }>();
  const failures = new Map<string, { until: number; status: number; message: string }>();
  const pending = new Map<string, Promise<Brief>>();
  let retryAt = 0;

  async function requestBrief(ticker: string): Promise<Brief> {
    const url = new URL('https://api.alphai.io/api/news/brief/');
    url.searchParams.set('tickers', ticker);
    url.searchParams.set('hours', '24');
    url.searchParams.set('limit', '8');
    const res = await request(url, {
      headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 429) {
      const time = now();
      retryAt = Math.max(retryAt, time + retrySeconds(res) * 1000);
      throw new BriefError(429, 'News request limit reached.', Math.ceil((retryAt - time) / 1000));
    }
    if (res.status === 401 || res.status === 403) {
      throw new BriefError(502, 'Check the AlphAI key on the Profitmaker server.', retrySeconds(res));
    }
    if (!res.ok) throw new BriefError(502, 'The news service is unavailable.', retrySeconds(res));
    return readBrief(await res.json(), ticker);
  }

  async function load(ticker: string): Promise<Brief> {
    try {
      const value = await requestBrief(ticker);
      failures.delete(ticker);
      remember(cache, ticker, { at: now(), value });
      return value;
    } catch (error) {
      const failure = publicFailure(error);
      // 429 applies to the whole server key. Other failures only pause this ticker.
      if (failure.status === 429) throw failure;
      if (failure.status === 404) cache.delete(ticker);
      const wait = failure.retryAfter ?? 60;
      remember(failures, ticker, { until: now() + wait * 1000, status: failure.status, message: failure.message });
      throw new BriefError(failure.status, failure.message, wait);
    }
  }

  return new Elysia().get('/brief', async ({ query, set }) => {
    set.headers['cache-control'] = 'private, no-store';
    try {
      const ticker = typeof query.symbol === 'string' ? newsTicker(query.symbol) : null;
      if (!ticker) throw new BriefError(400, 'Select a USD, USDT or USDC pair.');
      if (!key?.trim()) throw new BriefError(503, 'Set ALPHAI_API_KEY on the Profitmaker server.');
      const cached = cache.get(ticker);
      const ttl = query.refresh === '1' ? MINUTE : CACHE_TTL;
      const time = now();
      if (cached && time - cached.at < ttl) return cached.value;
      const wait = Math.ceil((retryAt - time) / 1000);
      if (wait > 0) throw new BriefError(429, 'News request limit reached.', wait);
      const failure = failures.get(ticker);
      if (failure && failure.until > time) {
        throw new BriefError(failure.status, failure.message, Math.ceil((failure.until - time) / 1000));
      }
      failures.delete(ticker);
      let result = pending.get(ticker);
      if (!result) {
        result = load(ticker).finally(() => pending.delete(ticker));
        pending.set(ticker, result);
      }
      return await result;
    } catch (error) {
      const failure = publicFailure(error);
      set.status = failure.status;
      if (failure.retryAfter) set.headers['retry-after'] = String(failure.retryAfter);
      return { error: failure.message, retryAfter: failure.retryAfter };
    }
  });
}

const backend: BackendModule = {
  async start() {
    return { routes: createRoutes(process.env.ALPHAI_API_KEY?.trim()) };
  },
};

export default backend;
