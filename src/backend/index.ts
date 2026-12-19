import { Elysia } from 'elysia';
import type { BackendModule } from '@profitmaker/module-sdk';
import { newsTicker, type Brief } from '../shared';
import { BriefError, readBrief } from './brief';

type RequestNews = (url: URL, init: RequestInit) => Promise<Response>;
const MINUTE = 60_000;
const CACHE_TTL = 15 * MINUTE;

// One cache per running module. Concurrent widgets share a request, including manual refreshes.
export function createRoutes(key: string | undefined, request: RequestNews = fetch, now = Date.now) {
  const cache = new Map<string, { at: number; value: Brief }>();
  const pending = new Map<string, Promise<Brief>>();
  let retryAt = 0;

  async function load(ticker: string): Promise<Brief> {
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
      const seconds = Number(res.headers.get('Retry-After'));
      const wait = Number.isSafeInteger(seconds) && seconds > 0 ? Math.min(seconds, 86400) : 60;
      retryAt = now() + wait * 1000;
      throw new BriefError(429, 'News request limit reached.', wait);
    }
    if (res.status === 401 || res.status === 403) {
      throw new BriefError(502, 'Check the AlphAI key on the Profitmaker server.');
    }
    if (!res.ok) throw new BriefError(502, 'The news service is unavailable.');
    const value = readBrief(await res.json(), ticker);
    if (cache.size >= 100 && !cache.has(ticker)) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    cache.set(ticker, { at: now(), value });
    return value;
  }

  return new Elysia().get('/brief', async ({ query, set }) => {
    set.headers['cache-control'] = 'private, no-store';
    try {
      const ticker = typeof query.symbol === 'string' ? newsTicker(query.symbol) : null;
      if (!ticker) throw new BriefError(400, 'Select a USD, USDT or USDC pair.');
      if (!key?.trim()) throw new BriefError(503, 'Set ALPHAI_API_KEY on the Profitmaker server.');
      const cached = cache.get(ticker);
      const ttl = query.refresh === '1' ? MINUTE : CACHE_TTL;
      if (cached && now() - cached.at < ttl) return cached.value;
      const wait = Math.ceil((retryAt - now()) / 1000);
      if (wait > 0) throw new BriefError(429, 'News request limit reached.', wait);
      let result = pending.get(ticker);
      if (!result) {
        result = load(ticker).finally(() => pending.delete(ticker));
        pending.set(ticker, result);
      }
      return await result;
    } catch (error) {
      const failure = error instanceof BriefError
        ? error : new BriefError(502, 'Could not load news. Try again later.');
      set.status = failure.status;
      if (failure.retryAfter) set.headers['retry-after'] = String(failure.retryAfter);
      return { error: failure.message };
    }
  });
}

const backend: BackendModule = {
  async start() {
    return { routes: createRoutes(process.env.ALPHAI_API_KEY?.trim()) };
  },
};

export default backend;
