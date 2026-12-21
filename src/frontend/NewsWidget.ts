import type { WidgetContext } from '@profitmaker/module-sdk/v2';
import { newsTicker, type Brief } from '../shared';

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
    if (story.url && /^https?:\/\//i.test(story.url)) {
      const link = element('a', story.title);
      link.href = story.url;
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

export function mountNews(el: HTMLElement, ctx: WidgetContext) {
  const root = element('section');
  root.className = 'pm-alphai';
  el.append(root);

  // The host sends the initial snapshot synchronously and aborts each selection on change or close.
  const unsubscribe = ctx.group.subscribe((group, signal) => {
    const symbol = group?.symbol;
    const ticker = symbol && newsTicker(symbol);
    root.replaceChildren();
    root.removeAttribute('aria-busy');
    root.removeAttribute('aria-label');
    if (!ticker) {
      root.append(element('p', symbol
        ? 'Choose a crypto pair quoted in USD, USDT or USDC.'
        : 'Select a trading pair in this widget’s group.'));
      return;
    }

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

    const load = async (refresh: boolean) => {
      if (signal.aborted) return;
      if (refresh) busy(true);
      try {
        const params = new URLSearchParams({ symbol: ticker });
        if (refresh) params.set('refresh', '1');
        const res = await ctx.fetch('/brief?' + params, { signal });
        if (signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          warn('Check your Profitmaker server connection and token.');
          return;
        }
        const data = await res.json().catch(() => null);
        if (signal.aborted) return;
        if (!res.ok) {
          const wait = Number(res.headers.get('Retry-After'));
          const retry = wait > 0 ? ' Retry in ' + Math.ceil(wait / 60) + ' min.' : '';
          warn((typeof data?.error === 'string' ? data.error : 'News unavailable.') + retry);
        } else if (data?.ticker === ticker && Array.isArray(data.stories)) {
          feed.replaceChildren(renderBrief(data));
        } else {
          warn('Unexpected server response.');
        }
      } catch {
        if (!signal.aborted) warn('Could not reach the news module. Check the Profitmaker server.');
      } finally {
        if (!signal.aborted) busy(false);
      }
    };

    busy(true);
    button.onclick = () => void load(true);
    // Avoid spending quota on intermediate symbols while moving through a list.
    const timer = setTimeout(() => void load(false), 300);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      button.onclick = null;
    }, { once: true });
  });

  return () => {
    unsubscribe();
    root.remove();
  };
}
