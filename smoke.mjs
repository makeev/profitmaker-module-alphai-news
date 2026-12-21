// Exercise the built ES module. Deliberately let fetch and JSON finish after abort.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const { profitmaker: manifest } = JSON.parse(readFileSync('package.json', 'utf8'));
const { default: module } = await import('./' + manifest.frontend.entry);
const [widget] = module.widgets;
const btc = 'BTC/USDT:USDT';
const eth = 'ETHUSDT';

function brief(ticker, title = ticker + ' headline') {
  return {
    ticker, generatedAt: '2026-12-19T13:00:00Z', truncated: true,
    stories: [{
      id: 'one', title, url: 'https://example.org/article',
      published: '2026-12-19T13:15:00+01:00', publisher: 'example.org',
    }],
  };
}

function mount(t, initial) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { window } = new JSDOM('<div id="widget"></div>');
  globalThis.document = window.document;
  const el = document.getElementById('widget');
  const requests = [];
  let current = initial ? { symbol: initial } : null;
  let listener;
  let controller;
  let unsubscribed = 0;
  function notify() {
    controller?.abort();
    controller = new AbortController();
    listener?.(current, controller.signal);
  }
  const ctx = {
    group: {
      get current() { return current; },
      subscribe(fn) {
        assert.equal(listener, undefined);
        listener = fn;
        notify();
        return () => {
          unsubscribed++;
          controller.abort();
          listener = undefined;
        };
      },
    },
    fetch(path, init) {
      const pending = Promise.withResolvers();
      requests.push({ path, init, signal: init?.signal, live: init?.signal?.aborted === false, ...pending });
      return pending.promise;
    },
  };
  const open = () => widget.mount(el, ctx);
  let dispose = open();
  function close() {
    dispose?.();
    dispose = undefined;
    assert.equal(listener, undefined);
    assert.equal(el.childNodes.length, 0);
  }
  t.after(() => {
    close();
    window.close();
    delete globalThis.document;
    // Assertions inside fetch would be caught by the widget as a transport failure.
    for (const request of requests) {
      assert.equal(request.live, true, 'each request must start with a live signal');
      assert.deepEqual(Object.keys(request.init), ['signal']);
      assert.equal(request.signal.aborted, true, 'close or group change must abort every request');
    }
  });
  return {
    el, requests, close,
    reopen() { dispose = open(); },
    select(symbol) { current = { symbol }; notify(); },
    update(patch) { current = { ...current, ...patch }; notify(); },
    tick(ms = 300) { t.mock.timers.tick(ms); },
    button: () => el.querySelector('button'),
    alert: () => el.querySelector('[role=alert]')?.textContent,
    get unsubscribed() { return unsubscribed; },
  };
}

test('standalone SDK 2 entry matches its manifest and contains no server credentials or React bridge', () => {
  assert.equal(module.sdk, 2);
  assert.equal(module.id, manifest.id);
  assert.equal(module.widgets.length, 1);
  assert.equal(widget.type, manifest.frontend.widgets[0].type);
  assert.equal(widget.title, manifest.frontend.widgets[0].title);
  assert.equal(typeof widget.mount, 'function');
  assert.doesNotMatch(readFileSync(manifest.frontend.entry, 'utf8'),
    /ALPHAI_API_KEY|api\.alphai\.io|Bearer |__PROFITMAKER__|react-dom/);
  assert.match(readFileSync(manifest.frontend.style, 'utf8'), /pm-alphai/);
});

test('missing group, unsupported quotes and cleared selection spend no quota', t => {
  const view = mount(t);
  assert.match(view.el.textContent, /Select a trading pair/);
  view.tick();
  view.select('ETH/BTC');
  assert.match(view.el.textContent, /Choose a crypto pair/);
  view.tick();
  view.select(btc);
  view.select(null);
  view.tick();
  assert.match(view.el.textContent, /Select a trading pair/);
  assert.equal(view.requests.length, 0);
  assert.equal(view.el.querySelector('section').hasAttribute('aria-busy'), false);
  assert.equal(view.el.querySelector('section').hasAttribute('aria-label'), false);
});

test('#207: initial BTC is in flight, ETH wins even when BTC eventually succeeds', async t => {
  const view = mount(t, btc);
  assert.match(view.el.textContent, /BTC-USD.*24h.*Loading/);
  view.tick();
  const [first] = view.requests;
  assert.equal(first.path, '/brief?symbol=BTC-USD');
  view.select(eth);
  assert.equal(first.signal.aborted, true);
  assert.doesNotMatch(view.el.textContent, /BTC/);
  assert.equal(view.button().disabled, true);
  view.tick();
  const second = view.requests[1];
  assert.equal(second.path, '/brief?symbol=ETH-USD');
  second.resolve(Response.json(brief('ETH-USD')));
  await settle();
  assert.match(view.el.textContent, /ETH-USD headline/);
  assert.match(view.el.textContent, /12:15 UTC.*selection/);
  assert.equal(view.el.querySelector('a').href, 'https://example.org/article');
  assert.equal(view.el.querySelector('a').target, '_blank');
  assert.equal(view.el.querySelector('a').rel, 'noopener noreferrer');
  assert.match(view.el.querySelector('small').textContent, /example\.org/);
  const before = view.el.innerHTML;
  first.resolve(Response.json(brief('BTC-USD')));
  await settle();
  assert.equal(view.el.innerHTML, before);
  view.select(null);
  assert.equal(second.signal.aborted, true);
  assert.doesNotMatch(view.el.textContent, /ETH|headline/);
});

test('a late JSON error cannot interrupt a newer load, even after switching back', async t => {
  const view = mount(t, btc);
  view.tick();
  const body = Promise.withResolvers();
  let reading = false;
  view.requests[0].resolve({
    status: 502, headers: new Headers(),
    json() { reading = true; return body.promise; },
  });
  await settle();
  assert.equal(reading, true);
  view.select(eth);
  view.tick();
  view.select(btc);
  view.tick();
  view.requests[1].reject(new Error('late network failure'));
  body.resolve({ error: 'stale response' });
  await settle();
  assert.equal(view.alert(), undefined);
  assert.equal(view.button().disabled, true);
  assert.equal(view.el.querySelector('section').getAttribute('aria-busy'), 'true');
  view.select(null);
  assert.equal(view.requests[2].signal.aborted, true);
  view.requests[2].resolve(Response.json(brief('BTC-USD')));
  await settle();
  assert.match(view.el.textContent, /Select a trading pair/);
  assert.doesNotMatch(view.el.textContent, /BTC|ETH|failure/);
});

test('refresh keeps only the same asset on failure and replaces it on success', async t => {
  const view = mount(t, eth);
  view.tick();
  view.requests[0].resolve(Response.json(brief('ETH-USD', '<b>ETH news</b>')));
  await settle();
  assert.equal(view.el.querySelector('b'), null);
  view.button().click();
  view.button().click();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests[1].path, '/brief?symbol=ETH-USD&refresh=1');
  view.requests[1].resolve(Response.json({ error: 'Rate limited.' }, {
    status: 429, headers: { 'Retry-After': '120' },
  }));
  await settle();
  assert.match(view.alert(), /2 min.*previous brief/);
  assert.match(view.el.textContent, /<b>ETH news<\/b>/);
  view.button().click();
  view.requests[2].resolve(Response.json({ ...brief('ETH-USD'), stories: [], truncated: false }));
  await settle();
  assert.equal(view.alert(), undefined);
  assert.match(view.el.textContent, /No matching stories/);
  assert.doesNotMatch(view.el.textContent, /ETH news|selection/);
  view.button().click();
  view.select(btc);
  assert.equal(view.requests[3].signal.aborted, true);
  assert.doesNotMatch(view.el.textContent, /ETH|No matching stories/);
});

test('close cancels debounce and active refresh, unsubscribes and allows a clean reopen', async t => {
  const view = mount(t, btc);
  view.close();
  view.tick();
  assert.equal(view.requests.length, 0);
  view.reopen();
  view.tick();
  view.requests[0].resolve(Response.json(brief('BTC-USD')));
  await settle();
  view.button().click();
  view.close();
  assert.equal(view.unsubscribed, 2);
  assert.equal(view.requests[1].signal.aborted, true);
  view.select(eth);
  view.tick();
  assert.equal(view.requests.length, 2);
  view.reopen();
  view.tick();
  view.requests[2].resolve(Response.json(brief('ETH-USD')));
  await settle();
  view.requests[1].reject(new Error('closed'));
  await settle();
  assert.match(view.el.textContent, /ETH-USD headline/);
  assert.doesNotMatch(view.el.textContent, /BTC/);
  assert.equal(view.alert(), undefined);
});

test('auth failures, missing server key, mismatched data and transport errors are recoverable', async t => {
  const view = mount(t, btc);
  view.tick();
  for (const [response, expected] of [
    [new Response('private', { status: 401 }), /Profitmaker server connection/],
    [new Response('private', { status: 403 }), /Profitmaker server connection/],
    [Response.json({ error: 'Set ALPHAI_API_KEY on the Profitmaker server.' }, { status: 503 }), /ALPHAI_API_KEY/],
    [Response.json(brief('ETH-USD')), /Unexpected/],
    [Response.json({ ...brief('BTC-USD'), generatedAt: 'garbage' }), /Unexpected/],
    [new Response('invalid'), /Unexpected/],
  ]) {
    view.requests.at(-1).resolve(response);
    await settle();
    assert.match(view.alert(), expected);
    assert.doesNotMatch(view.el.textContent, /private|ETH|previous brief/);
    view.button().click();
  }
  view.requests.at(-1).reject(new Error('private'));
  await settle();
  assert.match(view.alert(), /Could not reach/);
  view.select(eth);
  assert.equal(view.alert(), undefined);
});

test('waits the full 300 ms per ticker without deferring on metadata changes', t => {
  const view = mount(t, btc);
  view.tick(299);
  assert.equal(view.requests.length, 0);
  view.select(eth);
  view.tick(200);
  view.update({ color: 'green', name: 'Group two' });
  view.select('ETH/USDC');
  view.tick(99);
  assert.equal(view.requests.length, 0);
  view.tick(1);
  assert.deepEqual(view.requests.map(r => r.path), ['/brief?symbol=ETH-USD']);
});

test('same ticker preserves completed content, its error and the working refresh button', async t => {
  const view = mount(t, btc);
  view.tick();
  view.requests[0].resolve(Response.json(brief('BTC-USD')));
  await settle();
  const link = view.el.querySelector('a');
  const html = view.el.innerHTML;
  for (const patch of [
    { name: 'Other' }, { color: 'red' }, { account: 'second' },
    { exchange: 'other' }, { market: 'spot' }, { symbol: 'BTC/USDC' },
  ]) {
    view.update(patch);
    assert.equal(view.el.innerHTML, html);
    assert.equal(view.el.querySelector('a'), link);
    view.tick();
    assert.equal(view.requests.length, 1);
  }
  view.button().click();
  assert.equal(view.requests[1].path, '/brief?symbol=BTC-USD&refresh=1');
  view.requests[1].resolve(Response.json({ error: 'Limited.', retryAfter: 61 }, { status: 429 }));
  await settle();
  view.update({ account: null });
  view.tick();
  assert.match(view.alert(), /Retry in 2 min.*previous brief/);
  assert.equal(view.el.querySelector('a'), link);
  assert.equal(view.requests.length, 2);
  view.select(eth);
  assert.equal(view.alert(), undefined);
  assert.equal(view.el.querySelector('a'), null);
});

test('rotated signals resume only interrupted work, retaining refresh mode and ignoring old data', async t => {
  const view = mount(t, btc);
  view.tick();
  const initial = view.requests[0];
  view.update({ name: 'Renamed' });
  assert.equal(initial.signal.aborted, true);
  view.update({ color: 'orange' });
  view.tick();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests[1].path, '/brief?symbol=BTC-USD');
  initial.reject(new Error('late'));
  await settle();
  assert.equal(view.alert(), undefined);
  assert.equal(view.button().disabled, true);
  view.requests[1].resolve(Response.json(brief('BTC-USD', 'original')));
  await settle();
  view.button().click();
  const refresh = view.requests[2];
  const body = Promise.withResolvers();
  refresh.resolve({ ok: true, status: 200, json: () => body.promise });
  await settle();
  view.update({ exchange: 'second', symbol: 'BTCUSDC' });
  assert.equal(refresh.signal.aborted, true);
  assert.match(view.el.textContent, /original/);
  view.tick();
  const replacement = view.requests[3];
  assert.equal(replacement.path, '/brief?symbol=BTC-USD&refresh=1');
  replacement.resolve(Response.json(brief('BTC-USD', 'fresh')));
  await settle();
  body.resolve(brief('BTC-USD', 'late'));
  await settle();
  assert.equal(view.el.querySelector('a').textContent, 'fresh');
  assert.doesNotMatch(view.el.textContent, /late|original/);
  assert.equal(view.button().disabled, false);
  view.button().click();
  view.update({ name: 'Another' });
  view.select(eth);
  view.tick();
  assert.equal(view.requests.length, 6);
  assert.equal(view.requests[5].path, '/brief?symbol=ETH-USD');
  assert.doesNotMatch(view.el.textContent, /fresh|BTC/);
});

test('unsafe links render as text even if the server failed to filter them', async t => {
  const view = mount(t, btc);
  const data = brief('BTC-USD');
  data.stories = ['javascript:alert(1)', 'data:text/html,test', 'file:///test', '//example.org/x',
    'https://name:pass@example.org/x', null, 'http://example.org/ok'].map((url, i) =>
      ({ ...data.stories[0], id: String(i), title: 'Story ' + i, url }));
  view.tick();
  view.requests[0].resolve(Response.json(data));
  await settle();
  assert.equal(view.el.querySelectorAll('li span').length, 6);
  assert.deepEqual([...view.el.querySelectorAll('a')].map(a => a.href), ['http://example.org/ok']);
});

test('a stalled request times out and its late answer cannot replace a retry', async t => {
  const deadline = new AbortController();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  const view = mount(t, btc);
  view.tick();
  assert.deepEqual(timeout.mock.calls[0].arguments, [15_000]);
  deadline.abort();
  timeout.mock.restore();
  assert.equal(view.requests[0].signal.aborted, true);
  assert.match(view.alert(), /timed out/);
  assert.equal(view.button().disabled, false);
  view.button().click();
  view.requests[1].resolve(Response.json(brief('BTC-USD', 'new story')));
  await settle();
  view.requests[0].resolve(Response.json(brief('BTC-USD', 'expired story')));
  await settle();
  assert.match(view.el.textContent, /new story/);
  assert.doesNotMatch(view.el.textContent, /expired/);
  assert.equal(view.alert(), undefined);
});
