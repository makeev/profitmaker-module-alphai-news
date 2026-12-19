import { z } from 'zod';
import type { Brief, Story } from '../shared';

const briefSchema = z.object({
  generated_at: z.iso.datetime({ offset: true }),
  unknown_tickers: z.array(z.string()),
  events_truncated: z.boolean().default(false),
  events: z.array(z.object({
    story_id: z.string().min(1),
    title: z.string().trim().min(1),
    url: z.string(),
    source_domain: z.string(),
    time_published: z.iso.datetime({ offset: true }),
    matched_tickers: z.array(z.string()),
  })).max(20),
});

export class BriefError extends Error {
  constructor(public status: number, message: string, public retryAfter?: number) {
    super(message);
  }
}

function publisherLink(raw: string): string | null {
  try {
    const url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
      ? url.href : null;
  } catch {
    return null;
  }
}

export function readBrief(payload: unknown, ticker: string): Brief {
  const result = briefSchema.safeParse(payload);
  if (!result.success) throw new BriefError(502, 'The news response could not be read.');
  const { generated_at, unknown_tickers, events_truncated, events } = result.data;
  if (unknown_tickers.includes(ticker)) {
    throw new BriefError(404, 'AlphAI does not recognize this asset.');
  }
  const stories = new Map<string, Story>();
  for (const event of events) {
    if (!event.matched_tickers.includes(ticker) || stories.has(event.story_id)) continue;
    stories.set(event.story_id, {
      id: event.story_id,
      title: event.title,
      url: publisherLink(event.url),
      publisher: event.source_domain,
      published: event.time_published,
    });
  }
  return { ticker, generatedAt: generated_at, truncated: events_truncated, stories: [...stories.values()] };
}
