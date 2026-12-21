export const MODULE_ID = 'alphai-news';

export interface Story {
  id: string;
  title: string;
  publisher: string;
  published: string;
  url: string | null;
}

export interface Brief {
  ticker: string;
  generatedAt: string;
  truncated: boolean;
  stories: Story[];
}

// The selected instrument is a crypto pair. Bare BTC on a stock feed can be an ETF.
export function newsTicker(symbol: string): string | null {
  const value = symbol.trim().toUpperCase();
  const pair = /^([A-Z0-9]{1,16})[/-]?(USDT|USDC|USD)(?::([A-Z0-9]{1,16}))?$/.exec(value);
  if (!pair || (pair[3] && pair[3] !== pair[2] && pair[3] !== pair[1])) return null;
  return pair[1] + '-USD';
}

export function publisherLink(raw: string): string | null {
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href : null;
  } catch {
    return null;
  }
}
