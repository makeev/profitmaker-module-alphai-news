import { expect, spyOn, test } from 'bun:test';
import { parseModuleManifest } from '@profitmaker/module-sdk';
import { WIDGET_API_VERSION } from '@profitmaker/module-sdk/v2';
import pkg from '../package.json';
import { MODULE_ID, newsTicker } from '../src/shared';
import { createRoutes } from '../src/backend';

const key = 'fixture-key';
const story = {
  story_id: 'btc1',
  title: 'Two publishers cover one event',
  source_domain: 'example.org',
  time_published: '2026-12-19T10:00:00+00:00',
  url: 'https://example.org/article',
  matched_tickers: ['BTC-USD'],
  summary: 'extra text',
};
const brief = {
  generated_at: '2026-12-19T10:30:01.123456Z',
  unknown_tickers: [] as string[],
  events_truncated: false,
  events: [story],
};

function read(routes: ReturnType<typeof createRoutes>, symbol = 'BTC/USDT', refresh = false) {
  const params = new URLSearchParams({ symbol });
  if (refresh) params.set('refresh', '1');
  return routes.handle(new Request('http://localhost/brief?' + params));
}

test('the host accepts this network-only manifest', () => {
  const manifest = parseModuleManifest(pkg);
  expect(manifest.id).toBe(MODULE_ID);
  expect(manifest.permissions).toEqual(['network']);
  expect(Bun.semver.satisfies(WIDGET_API_VERSION, manifest.minTerminalApi)).toBe(true);
  expect(Bun.semver.satisfies('1.0.0', manifest.minTerminalApi)).toBe(false);
});

test('maps cash and swap pairs to the base crypto ticker', () => {
  for (const pair of ['BTCUSDT', 'BTC/USDT', 'BTC/USDT:USDT', 'btc-usd', 'BTC/USD:BTC']) {
    expect(newsTicker(pair)).toBe('BTC-USD');
  }
  expect(newsTicker('eth/usdc:usdc')).toBe('ETH-USD');
  for (const bad of ['', 'BTC', 'BTC/EUR', 'BTC/USDT:OTHER', 'BTC/USDT?x', 'BTC,ETH-USD']) {
    expect(newsTicker(bad)).toBeNull();
  }
});

test('no key or malformed symbol never calls a provider', async () => {
  let calls = 0;
  const mock = async () => { calls++; return Response.json(brief); };
  expect((await read(createRoutes(undefined, mock))).status).toBe(503);
  expect((await read(createRoutes('   ', mock))).status).toBe(503);
  expect((await read(createRoutes(key, mock), 'BTCUSD&hours=99')).status).toBe(400);
  expect(calls).toBe(0);
});

test('fixed source, authorization header and per-ticker grouping', async () => {
  const requests: { url: string; auth: string | null; redirect?: string }[] = [];
  const routes = createRoutes(key, async (url, init) => {
    requests.push({ url: String(url), auth: new Headers(init.headers).get('authorization'), redirect: init.redirect });
    return Response.json({
      ...brief,
      events_truncated: true,
      events: [story, { ...story, url: 'https://example.net/reprint' },
        { ...story, story_id: 'other', matched_tickers: ['ETH-USD'] },
        { ...story, story_id: 'btc2', url: 'javascript:alert(1)' },
        { ...story, story_id: 'btc3', url: 'https://name:pass@example.org/article' }],
    });
  });
  const result = await read(routes, 'BTC/USDT:USDT');
  expect(requests).toEqual([{
    url: 'https://api.alphai.io/api/news/brief/?tickers=BTC-USD&hours=24&limit=8',
    auth: 'Bearer fixture-key', redirect: 'error',
  }]);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  const body = await result.json();
  expect(body.ticker).toBe('BTC-USD');
  expect(body.truncated).toBe(true);
  expect(body.stories.map((s: {url: string | null}) => s.url)).toEqual([story.url, null, null]);
  expect(JSON.stringify(body)).not.toContain(key);
  expect(JSON.stringify(body)).not.toContain('extra text');
});

test('fresh empty response, unsupported ticker and invalid JSON are distinct', async () => {
  const mock = (payload: unknown) => createRoutes(key, async () => Response.json(payload));
  const result = await read(mock({ ...brief, events: [] }));
  expect(result.status).toBe(200);
  expect((await result.json()).stories).toEqual([]);
  expect((await read(mock({ ...brief, unknown_tickers: ['BTC-USD'] }))).status).toBe(404);
  expect((await read(mock({ events: null }))).status).toBe(502);
  expect((await read(createRoutes(key, async () => new Response('garbage')))).status).toBe(502);
});

test('coalesces requests, honors cache expiry and rate-limits manual refreshes', async () => {
  let calls = 0;
  let time = 0;
  const routes = createRoutes(key, async () => {
    calls++;
    await Bun.sleep(5);
    return Response.json(brief);
  }, () => time);
  await Promise.all([read(routes), read(routes, 'BTC-USD'), read(routes, 'BTCUSDC', true)]);
  expect(calls).toBe(1);
  time += 30_000;
  await read(routes, 'BTC-USD', true);
  expect(calls).toBe(1);
  time += 31_000;
  await read(routes, 'BTC-USD', true);
  expect(calls).toBe(2);
  time += 14 * 60_000;
  await read(routes);
  expect(calls).toBe(2);
  time += 61_000;
  await read(routes);
  expect(calls).toBe(3);
  await read(routes, 'ETHUSDT');
  expect(calls).toBe(4);
});

test('429 pauses requests across tickers until Retry-After passes', async () => {
  let time = 0;
  let calls = 0;
  const routes = createRoutes(key, async () => ++calls === 1
    ? new Response(key, { status: 429, headers: { 'Retry-After': '120' } })
    : Response.json(brief), () => time);
  const initial = await read(routes);
  expect(initial.status).toBe(429);
  expect(initial.headers.get('retry-after')).toBe('120');
  expect(await initial.json()).toEqual({ error: 'News request limit reached.', retryAfter: 120 });
  time += 20_000;
  const other = await read(routes, 'ETH-USD');
  expect(other.status).toBe(429);
  expect(other.headers.get('retry-after')).toBe('100');
  expect((await other.json()).retryAfter).toBe(100);
  expect(calls).toBe(1);
  time += 101_000;
  expect((await read(routes)).status).toBe(200);
});

test('never returns provider error text, even on transport failures', async () => {
  for (const request of [
    async () => new Response(key, {status: 401}),
    async () => new Response(key, {status: 500}),
    async () => { throw Error(key); },
  ]) {
    const response = await read(createRoutes(key, request));
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain(key);
  }
});

test('omitted optional truncation flag defaults to false', async () => {
  const routes = createRoutes(key, async () => Response.json({ ...brief, events_truncated: undefined }));
  const response = await read(routes);
  expect((await response.json()).truncated).toBe(false);
});

test('provider requests have an eight-second deadline', async () => {
  const timeout = spyOn(AbortSignal, 'timeout');
  let signal: AbortSignal | null | undefined;
  try {
    await read(createRoutes(key, async (_url, init) => {
      signal = init.signal;
      return Response.json(brief);
    }));
    expect(timeout).toHaveBeenCalledWith(8000);
    expect(timeout.mock.results[0].value).toBe(signal);
  } finally {
    timeout.mockRestore();
  }
});

test('unknown assets and temporary failures throttle regular and manual retries and recover', async () => {
  for (const fail of [
    () => Response.json({ ...brief, unknown_tickers: ['BTC-USD'] }),
    () => new Response(key, { status: 500 }),
    () => new Response(key, { status: 403 }),
    () => new Response('bad json'),
    () => { throw Error(key); },
  ]) {
    let calls = 0;
    let time = 0;
    const routes = createRoutes(key, async () => ++calls === 1 ? fail() : Response.json(brief), () => time);
    const first = await read(routes);
    expect([404, 502]).toContain(first.status);
    const error = await first.json();
    expect(error.retryAfter).toBe(60);
    expect(JSON.stringify(error)).not.toContain(key);
    time = 59_999;
    for (const refresh of [true, false, true, true]) {
      const result = await read(routes, 'BTCUSDC', refresh);
      expect(result.status).toBe(first.status);
      expect(result.headers.get('retry-after')).toBe('1');
      expect(await result.json()).toEqual({ error: error.error, retryAfter: 1 });
    }
    expect(calls).toBe(1);
    time = 60_000;
    const recovered = await Promise.all([read(routes), read(routes, 'BTCUSD', true)]);
    expect(recovered.map(r => r.status)).toEqual([200, 200]);
    expect(calls).toBe(2);
    expect((await read(routes, 'BTCUSD', true)).status).toBe(200);
    expect(calls).toBe(2);
  }
});

test('a failed refresh honors Retry-After without replacing a valid cached brief or pausing other assets', async () => {
  let calls = 0;
  let time = 0;
  const routes = createRoutes(key, async () => ++calls === 2
    ? new Response(key, { status: 503, headers: { 'Retry-After': '125' } })
    : Response.json(brief), () => time);
  expect((await read(routes)).status).toBe(200);
  time = 60_000;
  expect((await read(routes, 'BTCUSD', true)).status).toBe(502);
  time += 60_000;
  expect((await read(routes)).status).toBe(200);
  const retry = await read(routes, 'BTCUSD', true);
  expect(retry.status).toBe(502);
  expect((await retry.json()).retryAfter).toBe(65);
  expect(calls).toBe(2);
  expect((await read(routes, 'ETHUSDT')).status).toBe(200);
  expect(calls).toBe(3);
  time += 65_000;
  expect((await read(routes, 'BTCUSD', true)).status).toBe(200);
  expect(calls).toBe(4);
});

test('rate limits use a bounded delay, never shorten a simultaneous pause and stay local to the module', async () => {
  for (const [header, expected] of [['90000', 86400], ['invalid', 60], ['-1', 60]] as const) {
    const routes = createRoutes(key, async () =>
      new Response(key, { status: 429, headers: { 'Retry-After': header } }));
    const response = await read(routes);
    expect(response.headers.get('retry-after')).toBe(String(expected));
    expect((await response.json()).retryAfter).toBe(expected);
  }
  let time = 0;
  let calls = 0;
  const first = Promise.withResolvers<Response>();
  const second = Promise.withResolvers<Response>();
  const routes = createRoutes(key, async () => ++calls === 1 ? first.promise : second.promise, () => time);
  const a = read(routes);
  const b = read(routes, 'ETHUSDT');
  first.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '180' } }));
  await a;
  time = 20_000;
  second.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '15' } }));
  expect((await (await b).json()).retryAfter).toBe(160);
  const other = createRoutes('another-fixture', async () => Response.json(brief), () => time);
  expect((await read(other)).status).toBe(200);
  time = 179_999;
  expect((await read(routes, 'BTCUSDT', true)).status).toBe(429);
  expect(calls).toBe(2);
});

test('positive and negative caches each evict the oldest entry above 100 tickers', async () => {
  for (const status of [200, 500]) {
    let calls = 0;
    const routes = createRoutes(key, async () => {
      calls++;
      return Response.json(brief, { status });
    });
    for (let i = 0; i < 101; i++) await read(routes, 'T' + i + '-USD');
    expect(calls).toBe(101);
    await read(routes, 'T1-USD');
    expect(calls).toBe(101);
    await read(routes, 'T0-USD');
    expect(calls).toBe(102);
  }
});
