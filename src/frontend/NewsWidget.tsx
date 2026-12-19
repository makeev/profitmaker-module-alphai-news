import React from 'react';
import { getTerminal, useWidgetGroup, type WidgetProps } from '@profitmaker/module-sdk';
import { MODULE_ID, newsTicker, type Brief } from '../shared';
import './style.css';

const dateFormat = new Intl.DateTimeFormat('en', {
  month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23', timeZone: 'UTC',
});

function Stamp({ value }: { value: string }) {
  return <time dateTime={value}>{dateFormat.format(new Date(value))} UTC</time>;
}

function Feed({ ticker }: { ticker: string }) {
  const [brief, setBrief] = React.useState<Brief>();
  const [error, setError] = React.useState('');
  const [busy, setBusy] = React.useState(true);
  const [refresh, setRefresh] = React.useState(0);

  React.useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load() {
      setBusy(true);
      setError('');
      try {
        const params = new URLSearchParams({ symbol: ticker });
        if (refresh) params.set('refresh', '1');
        const res = await getTerminal().api.fetch('/api/modules/' + MODULE_ID + '/brief?' + params, { signal });
        if (signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          setError('Check your Profitmaker server connection and token.');
          return;
        }
        const data = await res.json();
        if (signal.aborted) return;
        if (!res.ok) {
          const wait = Number(res.headers.get('Retry-After'));
          const retry = wait > 0 ? ' Retry in ' + Math.ceil(wait / 60) + ' min.' : '';
          setError((typeof data?.error === 'string' ? data.error : 'News unavailable.') + retry);
        } else if (data?.ticker === ticker && Array.isArray(data.stories)) {
          setBrief(data);
        } else {
          setError('Unexpected server response.');
        }
      } catch {
        if (!signal.aborted) setError('Could not reach the news module. Check the Profitmaker server.');
      } finally {
        if (!signal.aborted) setBusy(false);
      }
    }

    // Avoid spending quota on intermediate symbols while the user moves through a list.
    const timer = setTimeout(load, refresh ? 0 : 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [ticker, refresh]);

  return (
    <section className="pm-alphai" aria-busy={busy} aria-label={ticker + ' news'}>
      <header>
        <strong>{ticker}</strong>
        <span>24h</span>
        <button type="button" disabled={busy} onClick={() => setRefresh(n => n + 1)}>
          {busy ? 'Loading…' : 'Refresh'}
        </button>
      </header>
      {error && <p role="alert">{error} {brief && 'Showing the previous brief.'}</p>}
      {brief && (
        <>
          <p>As of <Stamp value={brief.generatedAt} /></p>
          {brief.stories.length === 0 && <p>No matching stories in this brief.</p>}
          <ul>
            {brief.stories.map(story => (
              <li key={story.id}>
                {story.url
                  ? <a href={story.url} target="_blank" rel="noopener noreferrer">{story.title}</a>
                  : <span>{story.title}</span>}
                <small>{story.publisher} · <Stamp value={story.published} /></small>
              </li>
            ))}
          </ul>
          {brief.truncated && <p>Showing a selection of recent stories.</p>}
        </>
      )}
    </section>
  );
}

export function NewsWidget({ groupId }: WidgetProps) {
  const { symbol } = useWidgetGroup(groupId);
  const ticker = symbol && newsTicker(symbol);
  if (!ticker) {
    return <div className="pm-alphai"><p>
      {symbol ? 'Choose a crypto pair quoted in USD, USDT or USDC.' : 'Select a trading pair in this widget’s group.'}
    </p></div>;
  }
  // A new ticker must never display the previous asset's stories.
  return <Feed key={ticker} ticker={ticker} />;
}
