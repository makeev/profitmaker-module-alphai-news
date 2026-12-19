// Exercise the actual built browser entry with the host's single React instance.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';

const { profitmaker: manifest } = JSON.parse(readFileSync('package.json', 'utf8'));

test('built module follows its group, refreshes on demand and drops stale requests', async () => {
  const bundle = readFileSync(manifest.frontend.entry, 'utf8');
  assert.doesNotMatch(bundle, /ALPHAI_API_KEY|api\.alphai\.io|Bearer /);
  assert.match(readFileSync(manifest.frontend.style, 'utf8'), /pm-alphai/);

  const { window } = new JSDOM('<div id="widget"></div>');
  const requests = [];
  let widget;
  let symbol;
  let answer;
  const host = {
    React, jsxRuntime,
    widgets: { registerMany(list) { [widget] = list; } },
    hooks: {
      useWidgetGroup(id) {
        assert.equal(id, 'test-group');
        return { symbol, exchange: 'test', isComplete: !!symbol };
      },
    },
    api: {
      async fetch(path, { signal }) {
        requests.push({ path, signal });
        return answer();
      },
    },
  };
  Object.assign(globalThis, {
    window, document: window.document, __PROFITMAKER__: host, IS_REACT_ACT_ENVIRONMENT: true,
  });
  window.__PROFITMAKER__ = host;
  const { createRoot } = await import('react-dom/client');
  const { default: module } = await import('./' + manifest.frontend.entry);
  assert.equal(module.id, manifest.id);
  await module.register(host);
  assert.equal(widget.type, manifest.frontend.widgets[0].type);
  const el = window.document.querySelector('#widget');
  const root = createRoot(el);
  const select = async pair => {
    symbol = pair;
    await act(async () => root.render(React.createElement(widget.Component, { groupId: 'test-group' })));
  };
  try {
    await select(undefined);
    assert.match(el.textContent, /Select a trading pair/);
    await select('ETH/BTC');
    assert.match(el.textContent, /Choose a crypto pair/);
    assert.equal(requests.length, 0);

    let finish;
    answer = () => new Promise(resolve => { finish = resolve; });
    await select('BTC/USDT:USDT');
    await act(() => sleep(340));
    assert.equal(requests[0].path, '/api/modules/alphai-news/brief?symbol=BTC-USD');
    await select('ETHUSDT');
    assert.equal(requests[0].signal.aborted, true);
    await act(async () => finish(Response.json({ ticker: 'BTC-USD', stories: [] })));
    answer = () => Response.json({
      ticker: 'ETH-USD', generatedAt: '2026-12-19T13:00:00Z', truncated: true,
      stories: [{
        id: 'one', title: 'A sample ETH headline', url: 'https://example.org/article',
        published: '2026-12-19T12:15:00Z', publisher: 'example.org',
      }],
    });
    await act(() => sleep(340));
    assert.match(el.textContent, /A sample ETH headline/);
    assert.doesNotMatch(el.textContent, /BTC/);
    assert.equal(el.querySelector('a').href, 'https://example.org/article');
    assert.match(el.textContent, /selection/);
    answer = () => Response.json({ error: 'Rate limited.' }, { status: 429, headers: { 'Retry-After': '120' } });
    await act(async () => el.querySelector('button').click());
    await act(() => sleep(20));
    assert.equal(requests[2].path, '/api/modules/alphai-news/brief?symbol=ETH-USD&refresh=1');
    assert.match(el.querySelector('[role=alert]').textContent, /2 min.*previous brief/);
    await select('BTC/USDC');
    assert.doesNotMatch(el.textContent, /ETH/);
    await select(undefined);
    await act(() => sleep(340));
    assert.match(el.textContent, /Select a trading pair/);
    assert.equal(requests.length, 3, 'clearing a pending selection cancels its request');
  } finally {
    await act(async () => root.unmount());
    window.close();
  }
});
