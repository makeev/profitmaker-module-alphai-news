import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import { newsTicker, publisherLink, type Brief } from '../shared';

const dateFormat = new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23', timeZone: 'UTC',
});

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function stamp(value: string) {
  const time = element('time', dateFormat.format(new Date(value)) + ' UTC');
  time.dateTime = value;
  return time;
}

function renderBrief(brief: Brief) {
  const content = document.createDocumentFragment();
  const asOf = element('p', 'As of ');
  asOf.append(stamp(brief.generatedAt));
  content.append(asOf);
  if (!brief.stories.length) content.append(element('p', 'No matching stories in this brief.'));

  const list = element('ul');
  for (const story of brief.stories) {
    const item = element('li');
    const url = story.url && publisherLink(story.url);
    if (url) {
      const link = element('a', story.title);
      link.href = url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      item.append(link);
    } else {
      item.append(element('span', story.title));
    }
    const source = element('small', story.publisher + ' · ');
    source.append(stamp(story.published));
    item.append(source);
    list.append(item);
  }
  content.append(list);
  if (brief.truncated) content.append(element('p', 'Showing a selection of recent stories.'));
  return content;
}

// One feed per normalized ticker. The host rotates the group signal even on a rename.
function mountFeed(root: HTMLElement, ctx: WidgetContext, ticker: string, groupSignal: AbortSignal) {
  root.setAttribute('aria-label', ticker + ' news');
  const header = element('header');
  const button = element('button');
  button.type = 'button';
  header.append(element('strong', ticker), element('span', '24h'), button);
  const alert = element('p');
  alert.setAttribute('role', 'alert');
  const feed = element('div');
  root.append(header, feed);

  function busy(value: boolean) {
    root.setAttribute('aria-busy', String(value));
    button.disabled = value;
    button.textContent = value ? 'Loading…' : 'Refresh';
    if (value) alert.remove();
  }

  function warn(message: string) {
    alert.textContent = message + (feed.hasChildNodes() ? ' Showing the previous brief.' : '');
    feed.before(alert);
  }

  type Mode = 'initial' | 'refresh';
  let inFlight: Mode | undefined;

  async function load(mode: Mode) {
    const group = groupSignal;
    if (group.aborted) return;
    inFlight = mode;
    busy(true);
    const signal = AbortSignal.any([group, AbortSignal.timeout(15_000)]);
    function finish() {
      inFlight = undefined;
      busy(false);
    }
    function onAbort() {
      if (group.aborted) return;
      warn('The news module timed out. Try again.');
      finish();
    }
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const params = new URLSearchParams({ symbol: ticker });
      if (mode === 'refresh') params.set('refresh', '1');
      const res = await ctx.fetch('/brief?' + params, { signal });
      if (signal.aborted) return;
      if (res.status === 401 || res.status === 403) {
        warn('Check your Profitmaker server connection and token.');
        return;
      }
      const data = await res.json().catch(() => null);
      if (signal.aborted) return;
      if (!res.ok) {
        // Cross-origin clients may not be allowed to read Retry-After.
        const wait = Number(data?.retryAfter ?? res.headers.get('Retry-After'));
        const retry = Number.isSafeInteger(wait) && wait > 0 ? ' Retry in ' + Math.ceil(wait / 60) + ' min.' : '';
        warn((typeof data?.error === 'string' ? data.error : 'News unavailable.') + retry);
      } else if (data?.ticker === ticker && Array.isArray(data.stories)) {
        try {
          feed.replaceChildren(renderBrief(data));
        } catch {
          warn('Unexpected server response.');
        }
      } else {
        warn('Unexpected server response.');
      }
    } catch {
      if (!signal.aborted) warn('Could not reach the news module. Check the Profitmaker server.');
    } finally {
      signal.removeEventListener('abort', onAbort);
      if (!signal.aborted) finish();
    }
  }

  busy(true);
  button.onclick = () => void load('refresh');
  const schedule = (mode: Mode) => setTimeout(() => void load(mode), 300);
  let timer = schedule('initial');
  return {
    ticker,
    follow(signal: AbortSignal) {
      groupSignal = signal;
      // Only a request already sent was cancelled. A pending timer will use the latest signal.
      if (inFlight) {
        timer = schedule(inFlight);
        inFlight = undefined;
      }
    },
    dispose() {
      clearTimeout(timer);
      button.onclick = null;
    },
  };
}

export function mountNews(el: HTMLElement, ctx: WidgetContext) {
  const root = element('section');
  root.className = 'pm-alphai';
  el.append(root);

  let feed: ReturnType<typeof mountFeed> | undefined;
  const unsubscribe = ctx.group.subscribe((group, signal) => {
    const symbol = group?.symbol;
    const ticker = symbol && newsTicker(symbol);
    if (feed && feed.ticker === ticker) {
      feed.follow(signal);
      return;
    }

    feed?.dispose();
    root.replaceChildren();
    if (ticker) {
      feed = mountFeed(root, ctx, ticker, signal);
    } else {
      feed = undefined;
      root.removeAttribute('aria-busy');
      root.removeAttribute('aria-label');
      root.append(element('p', symbol
        ? 'Choose a crypto pair quoted in USD, USDT or USDC.'
        : 'Select a trading pair in this widget’s group.'));
    }
  });

  return () => {
    unsubscribe();
    feed?.dispose();
    root.remove();
  };
}
