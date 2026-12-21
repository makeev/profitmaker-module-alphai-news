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
      assert.deepEqual(Object.keys(init), ['signal']);
      assert.equal(init.signal, controller.signal);
      const pending = Promise.withResolvers();
      requests.push({ path, signal: init.signal, ...pending });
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
  });
  return {
    el, requests, close,
    reopen() { dispose = open(); },
    select(symbol) { current = { symbol }; notify(); },
    tick() { t.mock.timers.tick(300); },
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
